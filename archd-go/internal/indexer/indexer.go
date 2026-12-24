// Package indexer orchestrates the full file walk for a root directory:
// parses each file and writes symbols, imports and calls.
// On subsequent runs it only re-parses files whose mtime has changed.
package indexer

import (
	"database/sql"
	"fmt"
	"log"
	"os"
	"path"
	"path/filepath"
	"runtime"
	"slices"
	"sort"
	"strings"
	"sync"
	"sync/atomic"

	"github.com/google/uuid"

	"ambio.local/archd/internal/activity"
	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/hub"
	"ambio.local/archd/internal/parser"
)

var skipDirs = map[string]bool{
	"node_modules": true,
	".git":         true,
	".idea":        true,
	".vscode":      true,
	"dist":         true,
	"build":        true,
	"out":          true,
	".next":        true,
	"__pycache__":  true,
	"vendor":       true,
	"target":       true, // Rust/Maven
}

var livingTraceCounter atomic.Uint64

func nextLivingTraceID() string {
	return fmt.Sprintf("L%06d", livingTraceCounter.Add(1))
}

var sourceExts = map[string]bool{
	".ts": true, ".tsx": true, ".js": true, ".mjs": true, ".cjs": true,
	".jsx": true, ".py": true, ".go": true, ".rs": true, ".cs": true,
	".cpp": true, ".cc": true, ".cxx": true, ".hpp": true, ".hxx": true, ".c": true, ".h": true, ".rb": true, ".java": true,
	".hh": true, ".c++": true, ".kt": true, ".kts": true, ".swift": true, ".php": true,
	".scala": true, ".sc": true, ".groovy": true, ".lua": true, ".sh": true, ".bash": true, ".ex": true, ".exs": true,
	// Stylesheets: owned by a UI system and loaded by name, like any module.
	".css": true, ".scss": true, ".sass": true, ".less": true,
}

var documentExts = map[string]bool{
	".md": true, ".mdx": true, ".txt": true, ".rst": true, ".adoc": true,
}

// IsSupportedSourceFile is the single file-admission contract shared by the
// initial index, reconciliation, and the live watcher. The watcher used to own
// a shorter copy of this table, so files could exist after a cold index but
// silently stop updating during the same session.
func IsSupportedSourceFile(path string) bool {
	ext := strings.ToLower(filepath.Ext(path))
	return sourceExts[ext] || documentExts[ext]
}

// IsDocumentationFile marks readable repository context that belongs in the
// Documents library and stays off the architecture Floor.
func IsDocumentationFile(path string) bool {
	return documentExts[strings.ToLower(filepath.Ext(path))]
}

// IndexRoot walks the root directory and indexes all source files.
// ignoredPaths is a list of absolute path globs (e.g. "C:\proj\Library\**") to skip.
func IndexRoot(sqlDB *sql.DB, h *hub.Hub, root db.Root, ignoredPaths []string) error {
	log.Printf("[indexer] IndexRoot called: root=%s ignoredPaths=%v", root.Path, ignoredPaths)
	clearCancel(root.ID)
	defer clearCancel(root.ID)

	progress := newIndexProgress(h, root.WorkspaceID)
	progress.report(PhaseFinding, 0, 0)
	paths, err := collectSourcePaths(root, ignoredPaths, func(found int) {
		progress.report(PhaseFinding, found, 0)
	})
	if err != nil {
		return err
	}

	total := len(paths)
	log.Printf("[indexer] root %s - %d source files after ignore filtering", root.Path, total)

	// Map relPath → existing file record (for deduplication / position preservation).
	existing, err := buildExistingMap(sqlDB, root.ID)
	if err != nil {
		return err
	}

	// Files are parsed in parallel and stored by one writer, many to a
	// commit. SQLite takes one writer at a time anyway. Each parse is kept
	// for the project graph below, which needs every file's imports and calls.
	parsed := make(map[string]*parser.Result, total)
	progress.report(PhaseReading, 0, total)
	workers := runtime.GOMAXPROCS(0)
	jobs := make(chan string, workers*2)
	stored := make(chan indexedParse, storeBatch)
	var wg sync.WaitGroup
	var indexed atomic.Int32

	for i := 0; i < workers; i++ {
		wg.Add(1)
		go func() {
			defer wg.Done()
			for absPath := range jobs {
				relPath := relativeTo(root, absPath)
				if result, err := parser.ParseFile(absPath, relPath); err != nil {
					log.Printf("indexer: skip %s: %v", relPath, err)
				} else {
					stored <- indexedParse{absPath, result, indexedFile(root, relPath, absPath, result, existing)}
				}
				progress.report(PhaseReading, int(indexed.Add(1)), total)
			}
		}()
	}
	written := make(chan struct{})
	go func() {
		defer close(written)
		batch := make([]db.IndexedFile, 0, storeBatch)
		flush := func() {
			storeInBatches(batch, func(files []db.IndexedFile) error {
				return db.StoreIndexedFiles(sqlDB, files)
			}, func(file db.IndexedFile, err error) {
				log.Printf("indexer: skip %s: %v", file.File.RelPath, err)
			})
			batch = batch[:0]
		}
		for file := range stored {
			// Stored now, and the bulk of a parse: the graph has no use for them.
			file.result.VarRefs = nil
			parsed[file.absPath] = file.result
			if batch = append(batch, file.record); len(batch) == storeBatch {
				flush()
			}
		}
		flush()
	}()

	cancelled := false
	for _, p := range paths {
		if indexingCancelled(root.ID) {
			cancelled = true
			break
		}
		jobs <- p
	}
	close(jobs)
	wg.Wait()
	close(stored)
	<-written
	if cancelled {
		log.Printf("[indexer] root %s - indexing cancelled after %d of %d files", root.Path, indexed.Load(), total)
		h.Broadcast("indexing:cancelled", map[string]any{"workspaceId": root.WorkspaceID, "indexed": indexed.Load(), "total": total})
		return ErrIndexCancelled
	}

	// Imports and calls resolve once every file and its symbols are stored.
	progress.report(PhaseLinking, total, total)
	before, err := projectFileDependencies(sqlDB, root.ID)
	if err != nil {
		return err
	}
	if err := rebuildProjectGraph(sqlDB, root, parsed, before); err != nil {
		log.Printf("indexer: build project graph: %v", err)
	}

	if err := db.MarkRootIndexed(sqlDB, root.ID, SemanticEvidenceVersion); err != nil {
		log.Printf("indexer: mark indexed: %v", err)
	}
	if err := db.SetDetectionEvidenceVersion(sqlDB, root.ID, DetectionEvidenceVersion); err != nil {
		log.Printf("indexer: mark detection evidence: %v", err)
	}

	h.BroadcastIndexingComplete(root.WorkspaceID)
	return nil
}

// SemanticEvidenceVersion tracks resolver changes for previously indexed roots.
const SemanticEvidenceVersion = 4

// RefreshSemanticEvidence updates imports and calls written by older resolvers.
func RefreshSemanticEvidence(sqlDB *sql.DB, root db.Root) error {
	defer lockRoot(root.ID)()
	if err := buildImportDependencies(sqlDB, root); err != nil {
		return err
	}
	if err := rebuildAllCallGraph(sqlDB, root); err != nil {
		return err
	}
	return db.MarkRootSemanticEvidenceVersion(sqlDB, root.ID, SemanticEvidenceVersion)
}

func rebuildAllCallGraph(sqlDB *sql.DB, root db.Root) error {
	files, err := db.GetFilesByRoot(sqlDB, root.ID)
	if err != nil {
		return err
	}
	var rawCalls sync.Map
	for _, file := range files {
		result, err := parser.ParseFile(file.Path, file.RelPath)
		if err != nil {
			// A file Git has just deleted (a branch switch in progress) is
			// still a row until its removal is processed; one unreadable file
			// must not leave the whole project's calls stale.
			log.Printf("indexer: call graph skips %s: %v", file.RelPath, err)
			continue
		}
		// Store empty call sets too, so evidence removed since the old index is
		// removed from call_graph rather than surviving the migration.
		rawCalls.Store(file.ID, result.Calls)
	}
	return buildCallGraph(sqlDB, root, &rawCalls)
}

func projectFileDependencies(sqlDB *sql.DB, rootID string) ([]db.Dependency, error) {
	all, err := db.GetDependenciesByRoot(sqlDB, rootID)
	if err != nil {
		return nil, err
	}
	result := make([]db.Dependency, 0, len(all))
	for _, dep := range all {
		if dep.SrcType == "file" && dep.DstType == "file" && dep.DependencyType == "IMPORTS" {
			result = append(result, dep)
		}
	}
	return result, nil
}

func symbolNameSet(symbols []db.Symbol) map[string]struct{} {
	result := make(map[string]struct{}, len(symbols))
	for _, symbol := range symbols {
		result[symbol.Name] = struct{}{}
	}
	return result
}

func symbolResolutionChanged(before, after []db.Symbol) bool {
	left := symbolNameSet(before)
	right := symbolNameSet(after)
	if len(left) != len(right) {
		return true
	}
	for name := range left {
		if _, exists := right[name]; !exists {
			return true
		}
	}
	return false
}

func symbolHashesByName(symbols []db.Symbol) map[string][]string {
	result := make(map[string][]string)
	for _, symbol := range symbols {
		if symbol.Kind != "function" && symbol.Kind != "method" {
			continue
		}
		result[symbol.Name] = append(result[symbol.Name], symbol.BodyHash)
	}
	for name := range result {
		sort.Strings(result[name])
	}
	return result
}

// changedSymbolTouches returns stable file+symbol identities for functions
// whose definitions actually changed. Relationship updates use this evidence
// instead of promoting every retained call after any file write.
func changedSymbolTouches(fileID string, before, after []db.Symbol, contentChanged bool) map[string]struct{} {
	left := symbolHashesByName(before)
	right := symbolHashesByName(after)
	names := make(map[string]struct{}, len(left)+len(right))
	for name := range left {
		names[name] = struct{}{}
	}
	for name := range right {
		names[name] = struct{}{}
	}
	result := make(map[string]struct{})
	for name := range names {
		if !slices.Equal(left[name], right[name]) {
			result[touchedSymbolKey(fileID, name)] = struct{}{}
		}
	}
	// Calls outside a named function carry an empty CallerSymbol. They have no
	// symbol body to hash, so a real file edit is the narrowest available proof.
	if contentChanged {
		result[touchedSymbolKey(fileID, "")] = struct{}{}
	}
	return result
}

// duringReindex runs while ReindexFile is between storing a file and
// broadcasting it, where the project-wide rebuilds can take seconds. Tests use
// it to stand in for an agent editing the map in that window.
var duringReindex func(fileID string)

// ReindexFile re-parses a single file and updates its symbols and edges.
// Called by the watcher on file change events.
func ReindexFile(sqlDB *sql.DB, h *hub.Hub, root db.Root, absPath string) error {
	defer lockRoot(root.ID)()
	// A file that grew past the size limit (a regenerated bundle) keeps its
	// last parse rather than stalling the watcher on it.
	if skipsFile(absPath) {
		return nil
	}
	if awaitingResolution(absPath) {
		return nil
	}
	traceID := nextLivingTraceID()
	relPath, _ := filepath.Rel(root.Path, absPath)
	relPath = filepath.ToSlash(relPath)
	existing, _ := buildExistingMap(sqlDB, root.ID)

	// A new path may be a file that moved: it keeps its identity and system
	// (moves.go).
	movedFrom := ""
	var movedSystemID *string
	if _, known := existing[relPath]; !known {
		moveMu.Lock()
		// Read again under the lock: a removal that finished since the read
		// above has deleted its row and is claimable only as a removal.
		if fresh, err := buildExistingMap(sqlDB, root.ID); err == nil {
			existing = fresh
		}
		if moved, from, ok := adoptMovedFile(sqlDB, root, relPath, absPath, existing); ok {
			movedFrom, movedSystemID = from, moved.SystemID
			delete(existing, from)
			existing[relPath] = moved
		}
		moveMu.Unlock()
	}

	// Keep the previous file and symbols to detect changes after indexing.
	var prev *db.File
	var prevSyms []db.Symbol
	if p, ok := existing[relPath]; ok {
		prev = &p
		prevSyms, _ = db.GetSymbolsByFile(sqlDB, p.ID)
	}
	beforeDeps, err := projectFileDependencies(sqlDB, root.ID)
	if err != nil {
		return err
	}
	beforeCalls, err := db.GetCallEdgesByRoot(sqlDB, root.ID)
	if err != nil {
		return err
	}

	if err := indexOneFile(sqlDB, root, relPath, absPath, existing, nil); err != nil {
		return err
	}
	if movedFrom != "" {
		restoreMovedSystem(sqlDB, existing[relPath].ID, movedSystemID)
	}
	file, err := db.GetFileByRelPath(sqlDB, root.ID, relPath)
	if err != nil || file == nil {
		return err
	}
	newSyms, _ := db.GetSymbolsByFile(sqlDB, file.ID)
	if duringReindex != nil {
		duringReindex(file.ID)
	}
	move := gitWrote(sqlDB, root, relPath, absPath, false)
	contentChanged := file.ContentHash != "" && (prev == nil || prev.ContentHash != file.ContentHash)
	actor := activity.ActorFor(root.WorkspaceID)
	resolutionChanged := prev == nil || movedFrom != "" || symbolResolutionChanged(prevSyms, newSyms)

	// A new file can satisfy imports that were previously external/unresolved,
	// and a moved one changes how every import of it resolves. Existing-file
	// edits only need their own outgoing import set rebuilt.
	if prev == nil || movedFrom != "" {
		if err := buildImportDependencies(sqlDB, root); err != nil {
			log.Printf("indexer: rebuild project dependencies after creating %s: %v", relPath, err)
		}
	} else if err := rebuildDependenciesForFile(sqlDB, root, relPath); err != nil {
		log.Printf("indexer: rebuild dependencies for %s: %v", relPath, err)
	}

	// Adding/removing a symbol can change resolution for callers anywhere in
	// the project. A body-only change keeps topology stable and only requires
	// the edited caller's raw call sites to be refreshed.
	if resolutionChanged {
		if err := rebuildAllCallGraph(sqlDB, root); err != nil {
			log.Printf("indexer: rebuild project call graph after %s: %v", relPath, err)
		}
	} else if err := rebuildCallGraphForFile(sqlDB, root, *file); err != nil {
		log.Printf("indexer: rebuild call graph for %s: %v", relPath, err)
	}

	afterDeps, err := projectFileDependencies(sqlDB, root.ID)
	if err != nil {
		return err
	}
	afterCalls, err := db.GetCallEdgesByRoot(sqlDB, root.ID)
	if err != nil {
		return err
	}
	touchedSymbols := changedSymbolTouches(file.ID, prevSyms, newSyms, contentChanged)
	relationships := diffRelationshipChanges(
		beforeDeps, afterDeps, beforeCalls, afterCalls, touchedSymbols,
	)
	for i := range relationships {
		relationships[i].TraceID = traceID
		relationships[i].OriginID = file.ID
	}
	touchedNames := make([]string, 0, len(touchedSymbols))
	for key := range touchedSymbols {
		_, name, _ := strings.Cut(key, "\x00")
		if name == "" {
			name = "<module>"
		}
		touchedNames = append(touchedNames, name)
	}
	sort.Strings(touchedNames)

	// Reconcile planned UML elements against the new reality - this is how
	// the user's drawn boxes turn green as the agent builds them.
	if changed, err := db.ReconcilePlanned(sqlDB, root.WorkspaceID); err == nil {
		for _, p := range changed {
			log.Printf("[planned] %q → %s (%s)", p.Name, p.Status, p.DeclaredPath)
			h.BroadcastPatch(map[string]any{"workspaceId": root.WorkspaceID, "type": "planned:upserted", "payload": p})
		}
	}

	change := "updated"
	if prev == nil {
		change = "created"
	}

	// Journal the same facts we are about to broadcast, so the Morning Delta
	// can show this change to a user who was not watching. A pure no-op save
	// (unchanged content) is not an architectural fact and is not journaled.
	if contentChanged || prev == nil || movedFrom != "" {
		done := journalForMove(move, root, relPath, &actor)
		labeler := newSystemLabeler(sqlDB, root)
		kind := db.EventFileUpdated
		if prev == nil {
			kind = db.EventFileCreated
		}
		if movedFrom != "" {
			journalFileMoved(sqlDB, root, labeler, file, movedFrom, actor, traceID)
		} else {
			journalFileChange(sqlDB, root, labeler, file, kind, actor, traceID)
		}
		// A branch switch's file brings its relationships with it, including
		// ones between files it did not touch: none of that is anyone's edit.
		if move != moveSwitch {
			journalRelationships(sqlDB, root, labeler, relationships, actor, traceID)
		}
		done()
	}

	// Rebuilding dependencies and the call graph above can take seconds on a
	// large project, and an agent may place this file in a system meanwhile.
	// Its assignment is already saved and broadcast, so send the file as it is
	// stored now rather than as it was read before the rebuild.
	if current, err := db.GetFileByRelPath(sqlDB, root.ID, relPath); err == nil && current != nil {
		file = current
	}
	h.BroadcastPatch(map[string]any{"workspaceId": root.WorkspaceID,
		"type": "file:updated",
		"payload": FileUpdatePatch{
			File: file, Change: change, Animate: contentChanged || prev == nil, TraceID: traceID,
		},
	})
	log.Printf(
		"[living-flow] stage=backend-save trace=%s file=%s change=%s contentChanged=%t touched=%v relationships=%d",
		traceID, relPath, change, contentChanged, touchedNames, len(relationships),
	)
	for _, relationship := range relationships {
		log.Printf(
			"[living-flow] stage=backend-emit trace=%s origin=%s relationship=%s/%s semantic=%s->%s caller=%q callee=%q animate=%t",
			traceID, relationship.OriginID, relationship.Relationship, relationship.Change,
			relationship.Src, relationship.Dst,
			relationship.CallerSymbol, relationship.CalleeSymbol, relationship.Animate,
		)
		h.BroadcastPatch(map[string]any{"workspaceId": root.WorkspaceID,
			"type": "relationship:changed", "payload": relationship,
		})
	}
	return nil
}

// RemoveFile removes one watcher-deleted source file and broadcasts the
// relationship exits before the file tombstone, allowing the renderer to draw
// red directional pulses while both endpoints still exist on the Floor.
func RemoveFile(sqlDB *sql.DB, h *hub.Hub, root db.Root, absPath string) error {
	defer lockRoot(root.ID)()
	traceID := nextLivingTraceID()
	relPath, _ := filepath.Rel(root.Path, absPath)
	relPath = filepath.ToSlash(relPath)
	// Held until the row is gone: a create that adopted this row in between
	// (renaming it to its new path) would otherwise be deleted with it.
	moveMu.Lock()
	locked := true
	unlock := func() {
		if locked {
			locked = false
			moveMu.Unlock()
		}
	}
	defer unlock()
	file, err := db.GetFileByRelPath(sqlDB, root.ID, relPath)
	if err != nil || file == nil {
		return err
	}
	// Claimable by a create at another path for a moment: it may be a move.
	rememberRemoval(root.ID, *file)

	beforeDeps, err := projectFileDependencies(sqlDB, root.ID)
	if err != nil {
		return err
	}
	beforeCalls, err := db.GetCallEdgesByRoot(sqlDB, root.ID)
	if err != nil {
		return err
	}

	// Capture labels while the file and its membership still exist - the
	// journal has to be able to describe what was lost after it is gone.
	labeler := newSystemLabeler(sqlDB, root)
	lostSystemID, lostSystemName := labeler.systemOf(file.ID)

	if err := db.DeleteFileByID(sqlDB, file.ID); err != nil {
		return err
	}
	unlock()
	if err := buildImportDependencies(sqlDB, root); err != nil {
		return fmt.Errorf("rebuild imports after deleting %s: %w", relPath, err)
	}
	if err := rebuildAllCallGraph(sqlDB, root); err != nil {
		return fmt.Errorf("rebuild calls after deleting %s: %w", relPath, err)
	}
	afterDeps, err := projectFileDependencies(sqlDB, root.ID)
	if err != nil {
		return err
	}
	afterCalls, err := db.GetCallEdgesByRoot(sqlDB, root.ID)
	if err != nil {
		return err
	}

	relationships := diffRelationshipChanges(
		beforeDeps, afterDeps, beforeCalls, afterCalls, nil,
	)
	log.Printf(
		"[living-flow] stage=backend-delete trace=%s file=%s relationships=%d",
		traceID, relPath, len(relationships),
	)
	for i := range relationships {
		relationships[i].TraceID = traceID
		relationships[i].OriginID = file.ID
	}

	actor := activity.ActorFor(root.WorkspaceID)
	done := journalAsGit(sqlDB, root, relPath, absPath, true, &actor)
	journalRelationships(sqlDB, root, labeler, relationships, actor, traceID)
	journalFileDeleted(sqlDB, root, lostSystemID, lostSystemName, file, actor, traceID)
	done()

	for _, relationship := range relationships {
		log.Printf(
			"[living-flow] stage=backend-emit trace=%s origin=%s relationship=%s/%s semantic=%s->%s caller=%q callee=%q animate=%t",
			traceID, relationship.OriginID, relationship.Relationship, relationship.Change,
			relationship.Src, relationship.Dst,
			relationship.CallerSymbol, relationship.CalleeSymbol, relationship.Animate,
		)
		h.BroadcastPatch(map[string]any{"workspaceId": root.WorkspaceID,
			"type": "relationship:changed", "payload": relationship,
		})
	}
	h.BroadcastPatch(map[string]any{"workspaceId": root.WorkspaceID,
		"type": "file:deleted",
		"payload": FileDeletePatch{
			ID: file.ID, RelPath: file.RelPath, TraceID: traceID,
		},
	})
	return nil
}

// ─── Shape inference (docs/history/UML_UX_PLAN.md Rev 2b: shape = semantic role) ────────────
//
// Shape is what a node IS, not where it came from. Inferred each parse;
// files.shape_override (user/agent) always wins at display time. Guardrail:
// when unsure, it's a plain box - a wrong box is invisible, a wrong cylinder
// is a lie.

// Shape is only inferred from STRUCTURE the parser proved (the symbol table)
// - never from filename/path heuristics; guessing "cylinder" off a directory
// name is exactly the dumb-tool behavior Ambio exists to replace. Cylinder/
// hexagon exist on live files only via explicit shape_override (user/agent),
// where they are declared, not guessed.
func inferShape(relPath string, symbols []db.Symbol) (shape, displayName string) {
	base := strings.ToLower(relPath)
	if i := strings.LastIndex(base, "/"); i >= 0 {
		base = base[i+1:]
	}
	if i := strings.Index(base, "."); i > 0 {
		base = base[:i]
	}
	baseNorm := strings.NewReplacer("_", "", "-", "").Replace(base)

	// class-first: exactly one class, or a class whose name ≈ filename.
	var classes []db.Symbol
	for _, s := range symbols {
		if strings.EqualFold(s.Kind, "class") {
			classes = append(classes, s)
		}
	}
	classFirst := ""
	if len(classes) == 1 {
		classFirst = classes[0].Name
	} else {
		for _, c := range classes {
			if strings.EqualFold(strings.NewReplacer("_", "", "-", "").Replace(c.Name), baseNorm) {
				classFirst = c.Name
				break
			}
		}
	}

	if classFirst != "" {
		return "class", classFirst
	}
	return "", ""
}

// ─── Internals ────────────────────────────────────────────────────────────────

func indexOneFile(sqlDB *sql.DB, root db.Root, relPath, absPath string, existing map[string]db.File, rawCallsMap *sync.Map) error {
	result, err := parser.ParseFile(absPath, relPath)
	if err != nil {
		return err
	}
	return indexParsedFile(sqlDB, root, relPath, absPath, result, existing, rawCallsMap)
}

// indexParsedFile stores a file from a parse already made.
func indexParsedFile(sqlDB *sql.DB, root db.Root, relPath, absPath string, result *parser.Result, existing map[string]db.File, rawCallsMap *sync.Map) error {
	record := indexedFile(root, relPath, absPath, result, existing)
	if err := db.StoreIndexedFiles(sqlDB, []db.IndexedFile{record}); err != nil {
		return err
	}
	if rawCallsMap != nil && len(result.Calls) > 0 {
		rawCallsMap.Store(record.File.ID, result.Calls)
	}
	return nil
}

// indexedFile is what a parse stores: a file already known keeps its ID.
func indexedFile(root db.Root, relPath, absPath string, result *parser.Result, existing map[string]db.File) db.IndexedFile {
	fileID := uuid.New().String()
	if prev, ok := existing[relPath]; ok {
		fileID = prev.ID
	}
	shape, displayName := inferShape(relPath, result.Symbols)
	for i := range result.Symbols {
		result.Symbols[i].FileID = fileID
	}
	return db.IndexedFile{
		File: db.File{
			ID:          fileID,
			RootID:      root.ID,
			Path:        absPath,
			RelPath:     relPath,
			Language:    result.Language,
			SystemID:    nil, // assigned after clustering
			LineCount:   result.LineCount,
			Shape:       shape,
			DisplayName: displayName,
		},
		ContentHash: contentHash(absPath),
		Symbols:     result.Symbols,
		VarRefs:     aggregateVarRefs(fileID, result.VarRefs),
		Packages:    packageUses(result),
		EnvReads:    envReads(result),
	}
}

// aggregateVarRefs prepares parser var refs for storage: def/param/write are
// kept per-occurrence; reads are collapsed to one row per variable (count =
// number of reads, line = first read) so the table stays small. Single-char
// read-only names are dropped as noise, but names that are also defined/written
// are always kept.
func aggregateVarRefs(fileID string, refs []parser.VarRef) []db.VarRefRow {
	var out []db.VarRefRow
	type readAgg struct {
		line, count     int
		enclosingSymbol string
	}
	reads := make(map[string]*readAgg)
	nonRead := make(map[string]bool)

	for _, r := range refs {
		if r.Kind == "read" {
			a := reads[r.Name]
			if a == nil {
				reads[r.Name] = &readAgg{line: r.Line, count: 1, enclosingSymbol: r.EnclosingSymbol}
			} else {
				a.count++
			}
			continue
		}
		nonRead[r.Name] = true
		out = append(out, db.VarRefRow{
			FileID:          fileID,
			Variable:        r.Name,
			Kind:            r.Kind,
			Line:            r.Line,
			Count:           1,
			EnclosingSymbol: r.EnclosingSymbol,
		})
	}
	for name, a := range reads {
		if len(name) < 2 && !nonRead[name] {
			continue // single-char pure-read (loop counters etc.) - noise
		}
		out = append(out, db.VarRefRow{
			FileID:          fileID,
			Variable:        name,
			Kind:            "read",
			Line:            a.line,
			Count:           a.count,
			EnclosingSymbol: a.enclosingSymbol,
		})
	}
	return out
}

// buildCallGraph resolves raw parser calls into call trace connections between project files.
//
// Resolution strategy (language-agnostic, works for any codebase):
//
//  1. Build an inverted symbol index: functionName → []fileID that define it.
//     Any name NOT in this index is a built-in, stdlib, or external call - naturally filtered.
//
//  2. Unique match (high confidence): exactly one project file defines the name → record the call.
//
//  3. Ambiguous match: multiple files define the same name → use import/using relationships as a
//     tiebreaker. If imports narrow it to one file, record that. Otherwise skip to avoid noise.
//
// This deliberately avoids language-specific logic so it extends to any language Ambio supports.
func rebuildCallGraphForFile(sqlDB *sql.DB, root db.Root, file db.File) error {
	result, err := parser.ParseFile(file.Path, file.RelPath)
	if err != nil {
		return err
	}
	var rawCalls sync.Map
	// Store even an empty slice: removing the final call from a function must
	// clear the previous caller rows and emit a red relationship delta.
	rawCalls.Store(file.ID, result.Calls)
	return buildCallGraph(sqlDB, root, &rawCalls)
}

func buildCallGraph(sqlDB *sql.DB, root db.Root, rawCallsMap *sync.Map) error {
	rawCalls := make(map[string][]parser.RawCall)
	rawCallsMap.Range(func(k, v any) bool {
		rawCalls[k.(string)] = v.([]parser.RawCall)
		return true
	})
	log.Printf("[callgraph] raw call sites collected from %d files", len(rawCalls))
	if len(rawCalls) == 0 {
		return nil
	}

	// ── Step 1: Build inverted symbol index ──────────────────────────────────
	// symbolToFiles[name] = all project files that define a symbol with that name.
	// Names absent from this map are external/stdlib and are silently skipped.
	rows, err := sqlDB.Query(`
		SELECT f.id, s.name
		FROM symbols s
		JOIN files f ON f.id = s.file_id
		JOIN roots r ON r.id = f.root_id
		WHERE r.id = ?`, root.ID)
	if err != nil {
		return err
	}
	symbolToFiles := make(map[string][]string) // name → []fileID
	for rows.Next() {
		var fileID, symName string
		if err := rows.Scan(&fileID, &symName); err != nil {
			rows.Close()
			return err
		}
		symbolToFiles[symName] = append(symbolToFiles[symName], fileID)
	}
	rows.Close()
	log.Printf("[callgraph] symbol index: %d unique names across project", len(symbolToFiles))
	scopes, err := callScopes(sqlDB, root)
	if err != nil {
		return err
	}

	// ── Step 2: Build import map as tiebreaker for ambiguous names ───────────
	// Only used when multiple files define the same symbol name.
	deps, err := db.GetDependencies(sqlDB, root.WorkspaceID)
	if err != nil {
		return err
	}
	fileImports := make(map[string]map[string]bool) // callerFileID → set of imported fileIDs
	for _, dep := range deps {
		if dep.SrcType == "file" && dep.DstType == "file" && dep.DependencyType == "IMPORTS" {
			if fileImports[dep.Src] == nil {
				fileImports[dep.Src] = make(map[string]bool)
			}
			fileImports[dep.Src][dep.Dst] = true
		}
	}

	// Log a sample of call names that have NO match in the symbol index.
	missCount := 0
	for _, calls := range rawCalls {
		for _, call := range calls {
			if _, found := symbolToFiles[call.CalleeName]; !found {
				if missCount < 10 {
					log.Printf("[callgraph] unresolved call (not in symbol index): %q", call.CalleeName)
				}
				missCount++
			}
		}
	}
	log.Printf("[callgraph] %d call sites have no matching project symbol", missCount)

	// ── Step 3: Resolve each call site ───────────────────────────────────────
	type callKey struct{ callerSym, calleeFile, calleeSym string }
	totalTraces := 0
	resolvedCalls := make([]db.FileCalls, 0, len(rawCalls))

	for callerFileID, calls := range rawCalls {
		counts := make(map[callKey]int)
		imported := fileImports[callerFileID] // may be nil - that's fine

		for _, call := range calls {
			candidates := symbolToFiles[call.CalleeName]
			if len(candidates) == 0 {
				continue // not a project symbol - built-in or external
			}

			// Remove self-calls. Allocate a new slice - candidates shares its
			// backing array with the symbolToFiles map value, so filtering
			// in place (candidates[:0]) would corrupt the shared index.
			filtered := make([]string, 0, len(candidates))
			for _, fid := range candidates {
				if fid != callerFileID && scopes.reachable(callerFileID, fid, imported) {
					filtered = append(filtered, fid)
				}
			}
			if len(filtered) == 0 {
				continue
			}

			var resolved []string
			switch len(filtered) {
			case 1:
				// Unique match - only one project file defines this name.
				resolved = filtered
			default:
				// Ambiguous - try to narrow using import relationships.
				if len(imported) > 0 {
					for _, fid := range filtered {
						if imported[fid] {
							resolved = append(resolved, fid)
						}
					}
				}
				// If imports don't narrow it to one file, skip to avoid noise.
				if len(resolved) != 1 {
					resolved = nil
				}
			}

			for _, calleeFileID := range resolved {
				counts[callKey{call.CallerSymbol, calleeFileID, call.CalleeName}]++
			}
		}

		callTraces := make([]db.CallEdge, 0, len(counts))
		for key, count := range counts {
			callTraces = append(callTraces, db.CallEdge{
				CallerFile:   callerFileID,
				CallerSymbol: key.callerSym,
				CalleeFile:   key.calleeFile,
				CalleeSymbol: key.calleeSym,
				CallCount:    count,
			})
		}
		totalTraces += len(callTraces)
		resolvedCalls = append(resolvedCalls, db.FileCalls{FileID: callerFileID, Calls: callTraces})
	}
	storeInBatches(resolvedCalls, func(files []db.FileCalls) error {
		return db.ReplaceFileCalls(sqlDB, files)
	}, func(file db.FileCalls, err error) {
		log.Printf("indexer: upsert call traces for %s: %v", file.FileID, err)
	})
	log.Printf("[callgraph] resolved %d call traces across %d files", totalTraces, len(rawCalls))
	return nil
}

func buildExistingMap(sqlDB *sql.DB, rootID string) (map[string]db.File, error) {
	files, err := db.GetFilesByRoot(sqlDB, rootID)
	if err != nil {
		return nil, err
	}
	m := make(map[string]db.File, len(files))
	for _, f := range files {
		m[f.RelPath] = f
	}
	return m, nil
}

// buildImportDependencies scans all files for a root and creates IMPORTS dependencies.
// Called once after initial indexing when all file IDs are known.
// C# files resolve by the types they use; all others by import paths.
func buildImportDependencies(sqlDB *sql.DB, root db.Root) error {
	files, err := db.GetFilesByRoot(sqlDB, root.ID)
	if err != nil {
		return err
	}

	// Build relPath → fileID index for path-based import resolution (JS/TS/Go/Python).
	relToID := buildImportPathIndex(files)

	// C# files link by the types they use (csharp_links.go).
	csIndex := buildCSharpIndex(files, nil)

	for _, f := range files {
		if strings.HasSuffix(strings.ToLower(f.RelPath), ".cs") {
			if err := buildCSharpDependenciesForFile(sqlDB, root, f, csIndex); err != nil {
				log.Printf("indexer: cs dependencies for %s: %v", f.RelPath, err)
			}
		} else {
			if err := rebuildDependenciesForFileWithIndex(sqlDB, root, f, relToID); err != nil {
				log.Printf("indexer: dependencies for %s: %v", f.RelPath, err)
			}
		}
	}
	return nil
}

func rebuildDependenciesForFile(sqlDB *sql.DB, root db.Root, relPath string) error {
	files, err := db.GetFilesByRoot(sqlDB, root.ID)
	if err != nil {
		return err
	}
	f, err := db.GetFileByRelPath(sqlDB, root.ID, relPath)
	if err != nil || f == nil {
		return err
	}
	if strings.HasSuffix(strings.ToLower(relPath), ".cs") {
		return buildCSharpDependenciesForFile(sqlDB, root, *f, buildCSharpIndex(files, nil))
	}
	relToID := buildImportPathIndex(files)
	return rebuildDependenciesForFileWithIndex(sqlDB, root, *f, relToID)
}

func buildImportPathIndex(files []db.File) map[string]string {
	index := make(map[string]string, len(files)*4)
	relPaths := make(map[string]bool, len(files))
	for _, file := range files {
		relPaths[filepath.ToSlash(filepath.Clean(file.RelPath))] = true
	}
	goPackages := map[string][]string{}
	goModules := map[string]string{} // directory → module path of the go.mod governing it
	for _, file := range files {
		relPath := filepath.ToSlash(filepath.Clean(file.RelPath))
		noExt := strings.TrimSuffix(relPath, filepath.Ext(relPath))
		index[relPath] = file.ID
		// A stylesheet is only ever named with its extension from code, so it
		// must not answer for Button when Button.tsx sits beside Button.css.
		if parser.IsStylesheet(relPath) {
			continue
		}
		index[noExt] = file.ID
		index[idPrefix+file.ID] = relPath
		indexSuffixes(index, relPath, file.ID)

		if strings.EqualFold(filepath.Ext(relPath), ".py") {
			modulePath := noExt
			if strings.EqualFold(filepath.Base(noExt), "__init__") {
				modulePath = filepath.ToSlash(filepath.Dir(noExt))
				if modulePath == "." {
					modulePath = ""
				}
			}
			if modulePath != "" {
				index[modulePath] = file.ID
				index[strings.ReplaceAll(modulePath, "/", ".")] = file.ID
			}
			// Imports are relative to the source root, not the repo root: in
			// worker/pantry_worker/db.py, "pantry_worker.db" is the module.
			// The source root is the first folder up that is not a package.
			if rooted := pythonModuleFromSourceRoot(modulePath, relPaths); rooted != "" && rooted != modulePath {
				if _, taken := index[rooted]; !taken {
					index[rooted] = file.ID
					index[strings.ReplaceAll(rooted, "/", ".")] = file.ID
				}
			}
		}
		// A Go import names a package - a folder - through its module path.
		if strings.EqualFold(filepath.Ext(relPath), ".go") && !strings.HasSuffix(relPath, "_test.go") {
			dir := filepath.ToSlash(filepath.Dir(relPath))
			if importPath := goImportPath(file, dir, goModules); importPath != "" {
				goPackages[importPath] = append(goPackages[importPath], file.ID)
			}
		}
	}
	for importPath, ids := range goPackages {
		index[goPackagePrefix+importPath] = strings.Join(ids, ",")
	}
	addTailIndex(index, files)
	return index
}

const goPackagePrefix = "go:"

// Tail keys find a file or folder by the end of its path, for languages whose
// imports are rooted somewhere the index does not know (Java's
// src/main/java, Ruby's load path, C++ include directories):
//
//	#tail:a/b/C     the one file whose path, without extension, ends in a/b/C
//	#dirtail:a/b    every file of the one folder whose path ends in a/b
//
// A tail shared by two files or folders is ambiguous and maps to "".
const (
	tailPrefix    = "#tail:"
	dirTailPrefix = "#dirtail:"
)

func addTailIndex(index map[string]string, files []db.File) {
	dirFiles := map[string][]string{}
	for _, file := range files {
		relPath := filepath.ToSlash(filepath.Clean(file.RelPath))
		if parser.IsStylesheet(relPath) {
			continue // not a Java class, Ruby file or C++ source; see buildImportPathIndex
		}
		noExt := strings.TrimSuffix(relPath, filepath.Ext(relPath))
		segments := strings.Split(noExt, "/")
		for k := 1; k <= len(segments); k++ {
			key := tailPrefix + strings.Join(segments[len(segments)-k:], "/")
			if existing, taken := index[key]; taken && existing != file.ID {
				index[key] = ""
			} else {
				index[key] = file.ID
			}
		}
		dir := filepath.ToSlash(filepath.Dir(relPath))
		dirFiles[dir] = append(dirFiles[dir], file.ID)
	}
	dirOfTail := map[string]string{}
	for dir, ids := range dirFiles {
		if dir == "." {
			continue
		}
		segments := strings.Split(dir, "/")
		for k := 1; k <= len(segments); k++ {
			tail := strings.Join(segments[len(segments)-k:], "/")
			if other, taken := dirOfTail[tail]; taken && other != dir {
				index[dirTailPrefix+tail] = ""
				continue
			}
			dirOfTail[tail] = dir
			index[dirTailPrefix+tail] = strings.Join(ids, ",")
		}
	}
}

// stylesheetCandidates lists the files a stylesheet import may mean, in the
// order Sass and Less look: the name as written, then with each extension,
// as a partial (_name), and as a folder's index.
func stylesheetCandidates(dir, spec string) []string {
	target := path.Clean(path.Join(dir, spec))
	folder, name := path.Dir(target), path.Base(target)
	if parser.IsStylesheet(target) {
		return []string{target, path.Join(folder, "_"+name)}
	}
	if path.Ext(name) != "" {
		return []string{target} // @config "./tailwind.config.js"
	}
	// No extension: only ever a stylesheet, never the script of the same name.
	keys := []string{}
	for _, ext := range []string{".scss", ".sass", ".less", ".css"} {
		keys = append(keys, target+ext, path.Join(folder, "_"+name+ext))
	}
	for _, ext := range []string{".scss", ".sass", ".less", ".css"} {
		keys = append(keys, path.Join(target, "_index"+ext), path.Join(target, "index"+ext))
	}
	return keys
}

// resolveTextImport resolves the prefixed specs parser/imports_more.go and
// parser/stylesheets.go write. ok is false for any other spec.
func resolveTextImport(imported string, index map[string]string) (ids []string, ok bool) {
	one := func(keys ...string) []string {
		for _, key := range keys {
			if id := index[key]; id != "" {
				return []string{id}
			}
		}
		return nil
	}
	switch {
	case strings.HasPrefix(imported, parser.ImportJavaClass):
		return one(tailPrefix + strings.TrimPrefix(imported, parser.ImportJavaClass)), true
	case strings.HasPrefix(imported, parser.ImportJavaPkg):
		if joined := index[dirTailPrefix+strings.TrimPrefix(imported, parser.ImportJavaPkg)]; joined != "" {
			return strings.Split(joined, ","), true
		}
		return nil, true
	case strings.HasPrefix(imported, parser.ImportRustPath):
		// crate::a::b::C is a.rs, a/b.rs or a/b/mod.rs holding C: the longest
		// prefix of the path that is a module file.
		for p := strings.TrimPrefix(imported, parser.ImportRustPath); p != "." && p != "/" && p != ""; p = path.Dir(p) {
			if found := one(p, p+"/mod"); found != nil {
				return found, true
			}
		}
		return nil, true
	case strings.HasPrefix(imported, parser.ImportRubyPath):
		return one(strings.TrimPrefix(imported, parser.ImportRubyPath)), true
	case strings.HasPrefix(imported, parser.ImportRubyReq):
		spec := strings.TrimPrefix(imported, parser.ImportRubyReq)
		return one("lib/"+spec, spec, tailPrefix+spec), true
	case strings.HasPrefix(imported, parser.ImportStylesheetPath):
		dir, spec, _ := strings.Cut(strings.TrimPrefix(imported, parser.ImportStylesheetPath), "|")
		return one(stylesheetCandidates(dir, spec)...), true
	case strings.HasPrefix(imported, parser.ImportCppInc):
		dir, spec, _ := strings.Cut(strings.TrimPrefix(imported, parser.ImportCppInc), "|")
		// The header itself when it is indexed; otherwise the file that
		// implements it, found by the header's name without its extension.
		stem := strings.TrimSuffix(spec, path.Ext(spec))
		return one(path.Join(dir, spec), spec, path.Join(dir, stem), stem, tailPrefix+stem), true
	}
	return nil, false
}

// pythonModuleFromSourceRoot strips the folders above a module's top-level
// package: worker/pantry_worker/db → pantry_worker/db when pantry_worker has an
// __init__.py and worker does not.
func pythonModuleFromSourceRoot(modulePath string, relPaths map[string]bool) string {
	if modulePath == "" {
		return ""
	}
	parts := strings.Split(modulePath, "/")
	// Walk up from the module's folder while each folder is a package.
	start := len(parts) - 1
	for start > 0 && relPaths[strings.Join(parts[:start], "/")+"/__init__.py"] {
		start--
	}
	if start == 0 {
		return modulePath
	}
	return strings.Join(parts[start:], "/")
}

// goImportPath is the import path of a Go file's package: the governing
// go.mod's module path joined with the folder below it. Module lookups are
// cached per folder.
func goImportPath(file db.File, dir string, modules map[string]string) string {
	absDir := filepath.Dir(file.Path)
	relDir := dir
	var walked []string
	for {
		if module, ok := modules[relDir]; ok {
			return joinModule(module, walked)
		}
		body, err := os.ReadFile(filepath.Join(absDir, "go.mod"))
		if err == nil {
			module := ""
			for _, line := range strings.Split(string(body), "\n") {
				if fields := strings.Fields(line); len(fields) >= 2 && fields[0] == "module" {
					module = strings.Trim(fields[1], `"`)
					break
				}
			}
			modules[relDir] = module
			return joinModule(module, walked)
		}
		if relDir == "." || relDir == "" || relDir == "/" {
			modules[dir] = ""
			return ""
		}
		walked = append([]string{filepath.Base(relDir)}, walked...)
		relDir = filepath.ToSlash(filepath.Dir(relDir))
		absDir = filepath.Dir(absDir)
	}
}

func joinModule(module string, below []string) string {
	if module == "" {
		return ""
	}
	if len(below) == 0 {
		return module
	}
	return module + "/" + strings.Join(below, "/")
}

const idPrefix = "id:"

// resolveImportFileIDs is resolveImportFileID for imports that name several
// files: a Go package is every file in its folder; C/C++, Java, Kotlin, Rust,
// Ruby, PHP and Swift specs follow their own rules (imports_other.go).
func resolveImportFileIDs(file db.File, imported string, index map[string]string) []string {
	if ids, ok := resolveTextImport(imported, index); ok {
		return ids
	}
	relOf := func(id string) string { return index[idPrefix+id] }
	if ids, ok := resolveTextSpec(file, imported, index, relOf); ok {
		return ids
	}
	if strings.EqualFold(filepath.Ext(file.RelPath), ".go") {
		if joined, ok := index[goPackagePrefix+strings.TrimSpace(imported)]; ok {
			return strings.Split(joined, ",")
		}
	}
	if id, ok := resolveImportFileID(file, imported, index); ok {
		return []string{id}
	}
	return nil
}

func resolveImportFileID(file db.File, imported string, index map[string]string) (string, bool) {
	spec := strings.TrimSpace(imported)
	if spec == "" {
		return "", false
	}

	if strings.EqualFold(file.Language, "python") ||
		strings.EqualFold(filepath.Ext(file.RelPath), ".py") {
		if strings.HasPrefix(spec, ".") {
			dots := 0
			for dots < len(spec) && spec[dots] == '.' {
				dots++
			}
			base := filepath.ToSlash(filepath.Dir(file.RelPath))
			for level := 1; level < dots; level++ {
				base = filepath.ToSlash(filepath.Dir(base))
			}
			remainder := strings.ReplaceAll(spec[dots:], ".", "/")
			spec = filepath.ToSlash(filepath.Clean(filepath.Join(base, remainder)))
		} else {
			spec = strings.ReplaceAll(spec, ".", "/")
		}
	}

	candidate := filepath.ToSlash(filepath.Clean(spec))
	if id, ok := index[candidate]; ok {
		return id, true
	}
	for _, ext := range []string{".ts", ".tsx", ".js", ".jsx", ".py", ".go"} {
		if id, ok := index[candidate+ext]; ok {
			return id, true
		}
	}
	return "", false
}

func rebuildDependenciesForFileWithIndex(sqlDB *sql.DB, root db.Root, f db.File, relToID map[string]string) error {
	result, err := parser.ParseFile(f.Path, f.RelPath)
	if err != nil {
		return err
	}
	return writeFileImports(sqlDB, root, f, result, relToID)
}

// writeFileImports replaces a file's outgoing imports with those of a parse.
func writeFileImports(sqlDB *sql.DB, root db.Root, f db.File, result *parser.Result, relToID map[string]string) error {
	return writeImportTargets(sqlDB, root, f, importTargets(f, result, relToID))
}

// importTargets is the files f imports, as its parse reads them.
func importTargets(f db.File, result *parser.Result, relToID map[string]string) []string {
	var targets []string
	for _, imp := range result.Imports {
		for _, dstID := range resolveImportFileIDs(f, imp, relToID) {
			if dstID != f.ID {
				targets = append(targets, dstID)
			}
		}
	}
	return targets
}

// writeImportTargets replaces the parser's imports from f with targets.
func writeImportTargets(sqlDB *sql.DB, root db.Root, f db.File, targets []string) error {
	return db.ReplaceFileImports(sqlDB, []db.FileImports{fileImports(root, f, targets)})
}

func fileImports(root db.Root, f db.File, targets []string) db.FileImports {
	imports := make([]db.Dependency, 0, len(targets))
	for _, dstID := range targets {
		imports = append(imports, db.Dependency{
			WorkspaceID:    root.WorkspaceID,
			Src:            f.ID,
			Dst:            dstID,
			SrcType:        "file",
			DstType:        "file",
			DependencyType: "IMPORTS",
			CreatedBy:      "parser",
		})
	}
	return db.FileImports{FileID: f.ID, Imports: imports}
}
