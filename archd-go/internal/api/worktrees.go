package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"encoding/json"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"runtime"
	"slices"
	"strings"
	"time"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
	"ambio.local/archd/internal/indexer"
)

type rootOpenOptions struct {
	IgnoredPaths               []string
	SourceBoundariesReviewedAt *int64
}

// gitAppearsPoll is how often a project that is not a Git checkout checks
// whether it has become one.
const gitAppearsPoll = 2 * time.Second

type worktreeMonitor struct {
	cancel context.CancelFunc
	done   chan struct{}
	// resync asks the monitor to reconcile worktrees now (a focus change).
	resync chan struct{}
}

type pendingRootSync struct {
	root      db.Root
	fullIndex bool
}

func normalizedRootPath(path string) string {
	return normalizedRootPathForOS(resolvedRootPath(path), runtime.GOOS)
}

// resolvedRootPath canonicalizes a path through any symlinks along the way.
//
// macOS is why this exists: /tmp and /var are themselves symlinks into
// /private, so Git reports "/private/var/..." for a worktree the caller opened
// as "/var/...". Compared literally those look like two different roots, and
// the worktree's watcher is never registered. A path that does not exist yet
// cannot be resolved and keeps its literal form.
func resolvedRootPath(path string) string {
	if path == "" {
		return path
	}
	resolved, err := filepath.EvalSymlinks(path)
	if err != nil {
		return path
	}
	return resolved
}

func normalizedRootPathForOS(path, goos string) string {
	normalized := filepath.ToSlash(filepath.Clean(path))
	if goos == "windows" || goos == "darwin" {
		// filepath follows the running host, while tests and persisted metadata
		// can contain Windows separators on another host.
		normalized = strings.ReplaceAll(normalized, `\`, "/")
		// Both hosts are case-insensitive by default - Windows always, macOS
		// because APFS and HFS+ are unless deliberately formatted otherwise.
		// Linux is case-sensitive and must keep distinct roots distinct.
		return strings.ToLower(normalized)
	}
	return normalized
}

func sameRootPath(left, right string) bool {
	return normalizedRootPath(left) == normalizedRootPath(right)
}

func sameOptionalInt64(left, right *int64) bool {
	if left == nil || right == nil {
		return left == right
	}
	return *left == *right
}

func stableRootID(workspaceID, path string) string {
	sum := sha256.Sum256([]byte(workspaceID + "|" + normalizedRootPath(path)))
	return hex.EncodeToString(sum[:])[:32]
}

func ignoredPathsForWorktree(patterns []string, requestedRoot, targetRoot string) []string {
	requested := strings.TrimSuffix(filepath.ToSlash(filepath.Clean(requestedRoot)), "/")
	target := strings.TrimSuffix(filepath.ToSlash(filepath.Clean(targetRoot)), "/")
	translated := make([]string, 0, len(patterns))
	for _, pattern := range patterns {
		normalized := filepath.ToSlash(pattern)
		if len(normalized) >= len(requested) &&
			sameRootPath(normalized[:len(requested)], requested) &&
			(len(normalized) == len(requested) || normalized[len(requested)] == '/') {
			normalized = target + normalized[len(requested):]
		}
		translated = append(translated, normalized)
	}
	return translated
}

func (s *Server) discoverInitialWorktrees(rootPath string) ([]gitworktree.Worktree, bool) {
	worktrees, err := s.discoverWorktrees(rootPath)
	if err == nil {
		return worktrees, true
	}
	log.Printf("api: %v; using the requested folder as a single root", err)
	return []gitworktree.Worktree{{Path: filepath.Clean(rootPath), Primary: true}}, false
}

func canonicalGraphRoot(requestedPath, focusedPath string, worktrees []gitworktree.Worktree) (gitworktree.Worktree, bool) {
	// A checkout someone chose to show on the Floor wins while it exists.
	for _, worktree := range worktrees {
		if focusedPath != "" && sameRootPath(worktree.Path, focusedPath) {
			return worktree, true
		}
	}
	for _, worktree := range worktrees {
		if sameRootPath(worktree.Path, requestedPath) {
			return worktree, true
		}
	}
	for _, worktree := range worktrees {
		if worktree.Primary {
			return worktree, true
		}
	}
	if len(worktrees) > 0 {
		return worktrees[0], true
	}
	return gitworktree.Worktree{}, false
}

// narrowLegacyProjection moves a project opened at a folder inside a
// repository onto that folder when its map is still indexed at the
// repository's top level, as every such project was until October 2026. The
// folder's files keep their identity - systems, layout, history - and the
// rest of the repository leaves the map quietly (db.NarrowRootProjection).
// It returns the root the projection moved to, if it moved.
func (s *Server) narrowLegacyProjection(
	sqlDB *sql.DB,
	workspaceID string,
	existingByPath map[string]db.Root,
	canonical gitworktree.Worktree,
	options rootOpenOptions,
) (string, error) {
	if canonical.TopLevel == "" || sameRootPath(canonical.TopLevel, canonical.Path) {
		return "", nil
	}
	if _, opened := existingByPath[normalizedRootPath(canonical.Path)]; opened {
		return "", nil
	}
	whole, known := existingByPath[normalizedRootPath(canonical.TopLevel)]
	if !known || !whole.IsActive || whole.IndexedAt == nil || *whole.IndexedAt == 0 {
		return "", nil
	}
	prefix, err := filepath.Rel(canonical.TopLevel, canonical.Path)
	if err != nil {
		return "", err
	}
	prefix = filepath.ToSlash(prefix) + "/"
	folder := db.Root{
		ID:                         stableRootID(workspaceID, canonical.Path),
		WorkspaceID:                workspaceID,
		Path:                       filepath.Clean(canonical.Path),
		Branch:                     canonical.Branch,
		HeadCommit:                 canonical.HeadCommit,
		IsPrimary:                  canonical.Primary,
		IsActive:                   true,
		IgnoredPaths:               options.IgnoredPaths,
		SourceBoundariesReviewedAt: options.SourceBoundariesReviewedAt,
	}
	if folder.IgnoredPaths == nil {
		folder.IgnoredPaths, folder.SourceBoundariesReviewedAt = whole.IgnoredPaths, whole.SourceBoundariesReviewedAt
	}
	if err := db.UpsertRoot(sqlDB, folder); err != nil {
		return "", err
	}
	s.stopWatcher(whole.ID)
	kept, dropped, err := db.NarrowRootProjection(sqlDB, whole, folder, prefix)
	if err != nil {
		return "", fmt.Errorf("move the map onto %s: %w", canonical.Path, err)
	}
	log.Printf("api: the map moved onto %s (%d files kept, %d outside it left the map)", canonical.Path, kept, dropped)
	folder.IndexedAt, folder.SemanticEvidenceVersion = whole.IndexedAt, whole.SemanticEvidenceVersion
	existingByPath[normalizedRootPath(canonical.Path)] = folder
	whole.IndexedAt, whole.SemanticEvidenceVersion = nil, 0
	existingByPath[normalizedRootPath(whole.Path)] = whole
	return folder.ID, nil
}

// followCanonicalProjection keeps the one projection on the canonical
// checkout. When the Floor moves to another checkout (a focus change, or the
// focused worktree being removed), the file rows move with it rather than
// being dropped and re-indexed, so systems, layout and history keep their
// files. It returns the ID of the root the projection moved to, if it moved.
func (s *Server) followCanonicalProjection(
	sqlDB *sql.DB,
	existing []db.Root,
	existingByPath map[string]db.Root,
	canonicalPath string,
) (string, error) {
	target, known := existingByPath[normalizedRootPath(canonicalPath)]
	if !known {
		return "", nil
	}
	if count, err := db.CountFilesByRoot(sqlDB, target.ID); err != nil || count > 0 {
		return "", err
	}
	for _, source := range existing {
		if source.ID == target.ID {
			continue
		}
		count, err := db.CountFilesByRoot(sqlDB, source.ID)
		if err != nil {
			return "", err
		}
		if count == 0 {
			continue
		}
		s.stopWatcher(source.ID)
		target.Path = filepath.Clean(canonicalPath)
		movedFiles, err := db.MoveRootProjection(sqlDB, source, target)
		if err != nil {
			return "", fmt.Errorf("move the Floor from %s to %s: %w", source.Path, target.Path, err)
		}
		log.Printf("api: the Floor moved from %s to %s (%d files)", source.Path, target.Path, movedFiles)
		target.IndexedAt, target.SemanticEvidenceVersion = source.IndexedAt, source.SemanticEvidenceVersion
		existingByPath[normalizedRootPath(canonicalPath)] = target
		source.IndexedAt, source.SemanticEvidenceVersion = nil, 0
		existingByPath[normalizedRootPath(source.Path)] = source
		return target.ID, nil
	}
	return "", nil
}

// syncWorkspaceWorktrees keeps exactly one filesystem projection in the graph.
// Linked Git worktrees describe parallel branches; indexing each as another root
// duplicates every source file and corrupts system counts and classification.
// Their branch metadata remains discoverable through Git, while only the folder
// the user opened (or the primary worktree fallback) owns live file rows.
func (s *Server) syncWorkspaceWorktrees(
	sqlDB *sql.DB,
	workspaceID string,
	requestedPath string,
	worktrees []gitworktree.Worktree,
	options rootOpenOptions,
	scheduleIndex bool,
	reconcileExisting bool,
) (string, error) {
	existing, err := db.GetRoots(sqlDB, workspaceID)
	if err != nil {
		return "", err
	}
	existingByPath := make(map[string]db.Root, len(existing))
	for _, root := range existing {
		existingByPath[normalizedRootPath(root.Path)] = root
	}
	focusedPath := ""
	for _, root := range existing {
		if root.IsFocused && root.IsActive {
			focusedPath = root.Path
		}
	}
	// Whatever moves next, the map as it is now belongs to the branch the
	// live tables hold.
	if err := s.captureLiveBranch(sqlDB, workspaceID); err != nil {
		log.Printf("[archd] capture branch map for %s: %v", workspaceID, err)
	}
	canonical, ok := canonicalGraphRoot(requestedPath, focusedPath, worktrees)
	if !ok {
		return "", fmt.Errorf("no filesystem root discovered for %s", requestedPath)
	}
	moved, err := s.narrowLegacyProjection(sqlDB, workspaceID, existingByPath, canonical, options)
	if err != nil {
		return "", err
	}
	if moved == "" {
		moved, err = s.followCanonicalProjection(sqlDB, existing, existingByPath, canonical.Path)
		if err != nil {
			return "", err
		}
	}

	activeIDs := make(map[string]struct{}, len(worktrees))
	requestedRootID := ""
	rootsChanged := reconcileExisting || moved != ""
	topologyChanged := reconcileExisting || moved != ""
	canonicalPath := filepath.Clean(canonical.Path)
	for _, discovered := range worktrees {
		path := filepath.Clean(discovered.Path)
		prior, known := existingByPath[normalizedRootPath(path)]
		root := db.Root{
			ID:          stableRootID(workspaceID, path),
			WorkspaceID: workspaceID,
			Path:        path,
			Branch:      discovered.Branch,
			HeadCommit:  discovered.HeadCommit,
			IsPrimary:   discovered.Primary,
			IsActive:    true,
			IgnoredPaths: ignoredPathsForWorktree(
				options.IgnoredPaths,
				requestedPath,
				path,
			),
			SourceBoundariesReviewedAt: options.SourceBoundariesReviewedAt,
		}
		if known {
			root.ID = prior.ID
			root.IndexedAt = prior.IndexedAt
			root.SemanticEvidenceVersion = prior.SemanticEvidenceVersion
			if options.SourceBoundariesReviewedAt == nil && prior.SourceBoundariesReviewedAt != nil {
				root.IgnoredPaths = prior.IgnoredPaths
				root.SourceBoundariesReviewedAt = prior.SourceBoundariesReviewedAt
			}
		}
		isCanonical := sameRootPath(path, canonicalPath)
		if isCanonical {
			// The journal compares HEAD with the commit last indexed, so a branch
			// switched while Ambio was closed is not caught up as edits.
			seed := gitworktree.Head{Branch: root.Branch, Commit: root.HeadCommit}
			if known {
				seed = gitworktree.Head{Branch: prior.Branch, Commit: prior.HeadCommit}
			}
			indexer.SeedHead(root.ID, seed)
		}
		rootChanged := !known || !prior.IsActive || prior.Branch != root.Branch ||
			prior.HeadCommit != root.HeadCommit || prior.IsPrimary != root.IsPrimary ||
			!slices.Equal(prior.IgnoredPaths, root.IgnoredPaths) ||
			!sameOptionalInt64(prior.SourceBoundariesReviewedAt, root.SourceBoundariesReviewedAt)
		if rootChanged {
			if err := db.UpsertRoot(sqlDB, root); err != nil {
				return "", fmt.Errorf("register worktree %s: %w", path, err)
			}
			rootsChanged = true
			if !known || !prior.IsActive || prior.IsPrimary != root.IsPrimary {
				topologyChanged = true
			}
		}
		activeIDs[root.ID] = struct{}{}
		bindingMoved := false
		if isCanonical {
			folders := s.nestedRepositories(root)
			unlock := s.branchLock(workspaceID)
			var bindingErr error
			bindingMoved, bindingErr = s.reconcileBindings(sqlDB, root, folders, "")
			unlock()
			if bindingErr != nil {
				log.Printf("api: indexing paused: %v", bindingErr)
				s.startWatcher(sqlDB, root)
				s.invalidateCollisionCache(workspaceID)
				s.hub.Broadcast("checkouts:changed", map[string]any{"workspaceId": workspaceID})
				continue
			}
			if bindingMoved {
				rootsChanged = true
				s.hub.Broadcast("checkouts:changed", map[string]any{"workspaceId": workspaceID})
			}
			indexer.SeedRepositories(sqlDB, root, folders)
		}
		if sameRootPath(path, requestedPath) {
			requestedRootID = root.ID
		}
		if isCanonical {
			if known && (prior.HeadCommit != root.HeadCommit || prior.Branch != root.Branch) {
				indexer.NoteHead(sqlDB, root)
			}
			s.startWatcher(sqlDB, root)
		} else {
			s.stopWatcher(root.ID)
			removed, err := db.ClearRootGraphProjection(sqlDB, root.ID)
			if err != nil {
				return "", fmt.Errorf("clear linked worktree projection %s: %w", path, err)
			}
			if removed > 0 {
				log.Printf("api: removed %d duplicate file rows for linked worktree %s", removed, path)
				topologyChanged = true
			}
		}

		if !scheduleIndex || !isCanonical {
			continue
		}
		indexed := root.IndexedAt != nil && *root.IndexedAt > 0
		headChanged := known && prior.HeadCommit != root.HeadCommit
		switch {
		case moved == root.ID:
			// The Floor moved here from another checkout: same files, another
			// branch. Catch the projection up without journaling it.
			s.mu.Lock()
			s.rootQuietReconcile[root.ID] = true
			s.mu.Unlock()
			s.launchRootSync(sqlDB, root, false)
		case !indexed:
			// The first index of a large checkout takes minutes, and every
			// sync meanwhile sees the root unindexed. Asking again would
			// queue another full index after it, over and over.
			s.scheduleRootSync(sqlDB, root, true, false)
		case bindingMoved || reconcileExisting || headChanged || !prior.IsActive:
			if known && prior.IsActive && !slices.Equal(prior.IgnoredPaths, root.IgnoredPaths) {
				s.mu.Lock()
				// Keep the earliest scope if several changes arrive before a sync runs.
				if _, pending := s.rootScopeFrom[root.ID]; !pending {
					s.rootScopeFrom[root.ID] = prior.IgnoredPaths
				}
				s.mu.Unlock()
			}
			// A lazy API open may already be catching up this exact checkout.
			// Changed settings or checkout metadata must still run afterward.
			s.scheduleRootSync(sqlDB, root, false, rootChanged)
		}
	}

	for _, root := range existing {
		if !root.IsActive {
			continue
		}
		if _, remains := activeIDs[root.ID]; remains {
			continue
		}
		s.stopWatcher(root.ID)
		if err := db.DeactivateRoot(sqlDB, root.ID); err != nil {
			return "", fmt.Errorf("deactivate removed worktree %s: %w", root.Path, err)
		}
		log.Printf("api: worktree removed from active roots: %s", root.Path)
		rootsChanged = true
		topologyChanged = true
	}

	if requestedRootID == "" && len(worktrees) > 0 {
		requestedRootID = stableRootID(workspaceID, worktrees[0].Path)
		if prior, ok := existingByPath[normalizedRootPath(worktrees[0].Path)]; ok {
			requestedRootID = prior.ID
		}
	}
	if topologyChanged {
		s.reloadRegistry()
	}
	if _, err := s.ensureBranchMaps(sqlDB, workspaceID); err != nil {
		log.Printf("[archd] branch maps for %s: %v", workspaceID, err)
	}
	if moved != "" {
		// A snapshot built on the way says the Floor is still where it was.
		s.invalidateCollisionCache(workspaceID)
	}
	if rootsChanged {
		s.hub.Broadcast("roots:changed", map[string]any{"workspaceId": workspaceID})
	}
	return requestedRootID, nil
}

func (s *Server) launchRootSync(sqlDB *sql.DB, root db.Root, fullIndex bool) {
	s.scheduleRootSync(sqlDB, root, fullIndex, true)
}

func (s *Server) scheduleRootSync(sqlDB *sql.DB, root db.Root, fullIndex, queueWhileRunning bool) {
	s.mu.Lock()
	if s.rootSyncing[root.ID] {
		if queueWhileRunning {
			pending := s.rootSyncPending[root.ID]
			pending.root = root
			pending.fullIndex = pending.fullIndex || fullIndex
			s.rootSyncPending[root.ID] = pending
		}
		s.mu.Unlock()
		return
	}
	s.rootSyncing[root.ID] = true
	s.mu.Unlock()
	done, open := s.startBackground(root.WorkspaceID)
	if !open {
		s.mu.Lock()
		delete(s.rootSyncing, root.ID)
		s.mu.Unlock()
		return
	}

	go func() {
		defer done()
		defer func() {
			s.mu.Lock()
			delete(s.rootSyncing, root.ID)
			_, active := s.roots[root.ID]
			pending, hasPending := s.rootSyncPending[root.ID]
			delete(s.rootSyncPending, root.ID)
			s.mu.Unlock()
			if !active {
				_ = db.DeactivateRoot(sqlDB, root.ID)
			} else if hasPending {
				s.launchRootSync(sqlDB, pending.root, pending.fullIndex)
			}
		}()

		if err := verifyBindings(sqlDB, root); err != nil {
			return
		}
		if fullIndex && rootIndexed(sqlDB, root) {
			// Indexed by the sync that ran before this one was queued.
			fullIndex = false
		}
		mapChanged := fullIndex
		repositories := s.cachedNestedRepositories(root)
		repositoryHeads := indexer.RepositoryHeads(root, repositories)
		checkpoint := true
		if fullIndex {
			// Cleared here, not when asked: a full index already under way
			// must not have its files deleted from under it.
			if err := db.DeleteFilesByRoot(sqlDB, root.ID); err != nil {
				log.Printf("api: clear root %s: %v", root.Path, err)
				return
			}
			if err := indexer.IndexRoot(sqlDB, s.hub, root, root.IgnoredPaths); err != nil {
				log.Printf("api: index root %s: %v", root.Path, err)
				return
			}
			baselineAt := time.Now().UnixMilli()
			if err := db.SetDeltaReviewedAtForRoot(
				sqlDB, root.WorkspaceID, root.ID, baselineAt,
			); err != nil {
				log.Printf("api: baseline delta watermark for %s/%s: %v", root.WorkspaceID, root.ID, err)
			}
			if _, err := s.saveDeltaSnapshotForRoot(sqlDB, root, baselineAt); err != nil {
				log.Printf("api: baseline delta snapshot for %s/%s: %v", root.WorkspaceID, root.ID, err)
			}
		} else {
			s.mu.Lock()
			scopeFrom, rescope := s.rootScopeFrom[root.ID]
			delete(s.rootScopeFrom, root.ID)
			force := s.rootForceReindex[root.ID]
			delete(s.rootForceReindex, root.ID)
			quiet := s.rootQuietReconcile[root.ID]
			delete(s.rootQuietReconcile, root.ID)
			s.mu.Unlock()
			var changed int
			var err error
			if quiet {
				changed, err = indexer.ReconcileRootQuietly(sqlDB, s.hub, root, root.IgnoredPaths)
			} else if force {
				changed, err = indexer.ReindexRootInPlace(sqlDB, s.hub, root, root.IgnoredPaths)
			} else if rescope {
				changed, err = indexer.ReconcileScope(sqlDB, s.hub, root, scopeFrom, root.IgnoredPaths)
			} else {
				changed, err = indexer.ReconcileRoot(sqlDB, s.hub, root, root.IgnoredPaths)
			}
			if err != nil {
				log.Printf("api: reconcile %s: %v", root.Path, err)
				checkpoint = false
			}
			mapChanged = changed > 0 || quiet || force || rescope || err != nil
			if root.SemanticEvidenceVersion < indexer.SemanticEvidenceVersion {
				if err := indexer.RefreshSemanticEvidence(sqlDB, root); err != nil {
					log.Printf("api: refresh semantic evidence %s: %v", root.Path, err)
				} else {
					mapChanged = true
				}
			}
		}
		if root.IsPrimary {
			changed, err := indexer.SyncRepositoryFrames(sqlDB, root.WorkspaceID, repositories)
			if err != nil {
				log.Printf("api: synchronize repository frames %s: %v", root.Path, err)
			}
			mapChanged = mapChanged || changed
		}
		if checkpoint && len(repositoryHeads) > 0 && branchKey(root) == "" {
			unlock := s.branchLock(root.WorkspaceID)
			changed, err := s.nestedMapsLocked(sqlDB, root, repositoryHeads)
			if err == nil {
				if mergeErr := s.mergeNestedLocked(sqlDB, root); mergeErr != nil {
					log.Printf("api: merge repository maps: %v", mergeErr)
				}
				s.broadcastBranchMaps(root.WorkspaceID, "")
			}
			unlock()
			if err != nil {
				log.Printf("api: compose repository maps %s: %v", root.Path, err)
				checkpoint = false
			}
			mapChanged = mapChanged || changed
		}
		if checkpoint {
			if err := indexer.SaveIndexedRepositoryHeads(sqlDB, root, repositoryHeads); err != nil {
				log.Printf("api: checkpoint repository HEADs for %s: %v", root.Path, err)
			}
		}

		if err := indexer.EnsureDetectionEvidence(sqlDB, root); err != nil {
			log.Printf("api: detection evidence %s: %v", root.Path, err)
		}
		s.detectInfra(sqlDB, root)

		// Files a branch switch brought in take their place on the branch's
		// map (it broadcasts when it places any), then the map is on file as
		// the index left it.
		s.applyPendingBranchFiles(sqlDB, root.WorkspaceID)
		if err := s.captureLiveBranch(sqlDB, root.WorkspaceID); err != nil {
			log.Printf("[archd] capture branch map for %s: %v", root.WorkspaceID, err)
		}
		if mapChanged {
			s.hub.Broadcast("workspace:invalidate", map[string]string{"workspaceId": root.WorkspaceID})
		}
		s.invalidateCollisionCache(root.WorkspaceID)
		s.hub.Broadcast("delta:ready", map[string]any{
			"workspaceId": root.WorkspaceID,
			"rootId":      root.ID,
			"branch":      root.Branch,
		})
	}()
}

// rootIndexed reports whether a root's first full index has completed.
func rootIndexed(sqlDB *sql.DB, root db.Root) bool {
	roots, err := db.GetRoots(sqlDB, root.WorkspaceID)
	if err != nil {
		return false
	}
	for _, current := range roots {
		if current.ID == root.ID {
			return current.IndexedAt != nil && *current.IndexedAt > 0
		}
	}
	return false
}

func (s *Server) startWorktreeMonitor(
	sqlDB *sql.DB,
	workspaceID string,
	anchorPath string,
	options rootOpenOptions,
) {
	if s.worktreeRefresh <= 0 {
		return
	}
	s.mu.Lock()
	if _, exists := s.worktreeMonitors[workspaceID]; exists {
		s.mu.Unlock()
		return
	}
	ctx, cancel := context.WithCancel(context.Background())
	done := make(chan struct{})
	resync := make(chan struct{}, 1)
	s.worktreeMonitors[workspaceID] = worktreeMonitor{cancel: cancel, done: done, resync: resync}
	interval := s.worktreeRefresh
	s.mu.Unlock()

	go func() {
		defer close(done)
		var metadata *gitworktree.MetadataWatcher
		var changes <-chan struct{}
		var watchErrors <-chan error
		watch := func() bool {
			watcher, err := gitworktree.WatchMetadata(anchorPath)
			if err != nil {
				return false
			}
			metadata, changes, watchErrors = watcher, watcher.Changes(), watcher.Errors()
			return true
		}
		defer func() {
			if metadata != nil {
				metadata.Close()
			}
		}()
		// A folder that is not a Git checkout yet may become one (`git init`).
		// Checking for .git is a stat; branch tracking starts the moment it
		// appears instead of at the next safety refresh or restart.
		var notGit <-chan time.Time
		if !watch() {
			log.Printf("api: %s is not a Git checkout; watching for one", anchorPath)
			poll := time.NewTicker(gitAppearsPoll)
			defer poll.Stop()
			notGit = poll.C
		} else if floor, _, err := s.focusedRoot(sqlDB, workspaceID); err == nil && branchKey(floor) == "" {
			// It became a checkout after the open read it and before the watch began.
			select {
			case resync <- struct{}{}:
			default:
			}
		}
		ticker := time.NewTicker(interval)
		defer ticker.Stop()
		// Other checkouts are not watched file by file; their changes reach the
		// Floor's overlays by polling Git here and pushing only differences.
		checkoutPoll := time.NewTicker(s.checkoutPoll)
		defer checkoutPoll.Stop()
		// Reading every checkout takes many Git processes. It runs beside this
		// loop, one at a time, so a branch switch never waits for it.
		lastCheckouts := ""
		checkoutsRead := make(chan string, 1)
		readingCheckouts := false
		defer func() {
			if readingCheckouts {
				<-checkoutsRead // the project's database closes after this loop
			}
		}()
		var frameRootID string
		var frameFolders []string
		var nextBindingReview time.Time
		var debounce *time.Timer
		var debounceC <-chan time.Time
		defer func() {
			if debounce != nil {
				debounce.Stop()
			}
		}()
		reconcile := func() {
			if notGit != nil {
				// A plain parent has no worktree list. Its children can still
				// move or be replaced while the project is open.
				floor, _, err := s.focusedRoot(sqlDB, workspaceID)
				if err != nil || branchKey(floor) != "" {
					return
				}
				folders := s.nestedRepositories(floor)
				unlock := s.branchLock(workspaceID)
				moved, err := s.reconcileBindings(sqlDB, floor, folders, "")
				unlock()
				if moved || err != nil {
					s.invalidateCollisionCache(workspaceID)
					s.hub.Broadcast("checkouts:changed", map[string]any{"workspaceId": workspaceID})
				}
				if moved && err == nil {
					indexer.SeedRepositories(sqlDB, floor, folders)
					s.launchRootSync(sqlDB, floor, false)
				}
				return
			}
			worktrees, err := s.discoverWorktrees(anchorPath)
			if err != nil {
				log.Printf("api: refresh worktrees for %s: %v", workspaceID, err)
				return
			}
			if _, err := s.syncWorkspaceWorktrees(
				sqlDB, workspaceID, anchorPath, worktrees, options, true, false,
			); err != nil {
				log.Printf("api: reconcile worktrees for %s: %v", workspaceID, err)
			}
		}
		for {
			select {
			case <-ctx.Done():
				return
			case _, ok := <-changes:
				if !ok {
					changes = nil
					continue
				}
				if debounce == nil {
					debounce = time.NewTimer(200 * time.Millisecond)
				} else {
					if !debounce.Stop() {
						select {
						case <-debounce.C:
						default:
						}
					}
					debounce.Reset(200 * time.Millisecond)
				}
				debounceC = debounce.C
			case <-debounceC:
				debounceC = nil
				reconcile()
			case err, ok := <-watchErrors:
				if !ok {
					watchErrors = nil
					continue
				}
				log.Printf("api: Git metadata watcher for %s: %v", workspaceID, err)
			case <-ticker.C:
				if notGit == nil {
					reconcile()
				}
			case <-resync:
				if notGit != nil {
					if _, err := os.Stat(filepath.Join(anchorPath, ".git")); err == nil && watch() {
						notGit = nil
						log.Printf("api: %s became a Git checkout", anchorPath)
					}
				}
				reconcile()
			case lastCheckouts = <-checkoutsRead:
				readingCheckouts = false
			case <-checkoutPoll.C:
				if floor, _, err := s.focusedRoot(sqlDB, workspaceID); err == nil {
					if err := verifyBindings(sqlDB, floor); err != nil {
						if time.Now().After(nextBindingReview) {
							reconcile()
							nextBindingReview = time.Now().Add(30 * time.Second)
						}
						continue
					}
					if !nextBindingReview.IsZero() {
						nextBindingReview = time.Time{}
						s.invalidateCollisionCache(workspaceID)
						s.hub.Broadcast("checkouts:changed", map[string]any{"workspaceId": workspaceID})
						s.launchRootSync(sqlDB, floor, false)
					}
					moved := false
					repositories := s.cachedNestedRepositories(floor)
					for _, repository := range repositories {
						moved = indexer.NoteRepositoryHead(sqlDB, floor, repository) || moved
					}
					s.mu.RLock()
					syncing := s.rootSyncing[floor.ID]
					s.mu.RUnlock()
					if moved {
						s.launchRootSync(sqlDB, floor, false)
					} else if floor.IsPrimary && !syncing &&
						(floor.ID != frameRootID || !slices.Equal(frameFolders, repositories)) {
						// Discovering a new nested checkout during a long-lived
						// session must establish its binding too.
						unlock := s.branchLock(workspaceID)
						_, bindErr := s.reconcileBindings(sqlDB, floor, repositories, "")
						unlock()
						if bindErr != nil {
							continue
						}
						changed, err := indexer.SyncRepositoryFrames(sqlDB, workspaceID, repositories)
						if err != nil {
							log.Printf("api: synchronize repository frames %s: %v", floor.Path, err)
						} else {
							frameRootID, frameFolders = floor.ID, repositories
							if changed {
								s.hub.Broadcast("workspace:invalidate", map[string]string{"workspaceId": workspaceID})
							}
						}
					}
				}
				if readingCheckouts {
					continue
				}
				readingCheckouts = true
				go func(last string) {
					// Edits through Ambio capture at once (broadcastMeaning); this
					// catches what the indexer places on its own, every few seconds.
					s.captureLiveBranchEvery(sqlDB, workspaceID, 10*time.Second)
					s.detectBranchMerges(sqlDB, workspaceID)
					checkoutsRead <- s.pushCheckoutChanges(sqlDB, workspaceID, last)
				}(lastCheckouts)
			case <-notGit:
				if _, err := os.Stat(filepath.Join(anchorPath, ".git")); err != nil || !watch() {
					continue
				}
				notGit = nil
				log.Printf("api: %s became a Git checkout", anchorPath)
				reconcile()
			}
		}
	}()
}

func (s *Server) handleRoots(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.NotFound(w, r)
		return
	}
	workspaceID := r.URL.Query().Get("workspace")
	sqlDB, err := s.dbFor(workspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	roots, err := db.GetActiveRoots(sqlDB, workspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	jsonOK(w, roots)
}

// pushCheckoutChanges rebuilds the checkouts snapshot when the project has
// more than one checkout and announces it if anything changed since last.
func (s *Server) pushCheckoutChanges(sqlDB *sql.DB, workspaceID, last string) string {
	roots, err := db.GetActiveRoots(sqlDB, workspaceID)
	if err != nil || len(roots) < 2 {
		return last
	}
	snapshot, err := s.shareCheckouts(sqlDB, workspaceID, time.Now().UnixMilli(), true)
	if err != nil {
		return last
	}
	encoded, err := json.Marshal(snapshot)
	if err != nil {
		return last
	}
	fingerprint := string(encoded)
	if fingerprint == last {
		return last
	}
	if last != "" {
		s.hub.Broadcast("checkouts:changed", map[string]any{"workspaceId": workspaceID})
	}
	return fingerprint
}

// nestedRepositories lists the Git repositories inside a root.
func (s *Server) nestedRepositories(root db.Root) []string {
	return indexer.Repositories(root)
}
