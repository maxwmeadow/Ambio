package api

import (
	"context"
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"sync"
	"time"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
)

// A map per branch (DECISIONS 2026-11-24, db/branch_maps.go). The live tables
// hold the map of the branch on the Floor. Its layer is captured from them
// after every change, so it is always on file; switching branches writes the
// new branch's map into the tables. Agents working on another branch read and
// edit that branch's map through a shadow map on their own connection, found
// from their working folder. Merging a branch's code brings its layer into
// the target's map as ordinary meaning edits, so the merge is in Review
// Changes and can be undone; edits that clash wait for the person.
//
//	GET  /api/branch-maps?workspace=           branches, their changes, clashes
//	POST /api/branch-maps/merge    {workspaceId, branch, into?}
//	POST /api/branch-maps/resolve  {workspaceId, into, actor?, choices[{keys[], revision, choice: ours|theirs}]}
//	POST /api/branch-maps/dismiss  {workspaceId, branch}

type branchMapRuntime struct {
	mu          sync.Mutex
	locks       map[string]*sync.Mutex
	timers      map[string]*time.Timer
	lastDetect  map[string]time.Time
	lastCapture map[string]time.Time
	// Only the notice is temporary. The source layer stays on disk for retry.
	mergeErrors map[string]map[string]string
	// shadows keeps another branch's map open between an agent's reads.
	shadows map[string]*keptShadow
}

func newBranchMapRuntime() *branchMapRuntime {
	return &branchMapRuntime{
		locks: map[string]*sync.Mutex{}, timers: map[string]*time.Timer{},
		lastDetect: map[string]time.Time{}, lastCapture: map[string]time.Time{},
		mergeErrors: map[string]map[string]string{},
		shadows:     map[string]*keptShadow{},
	}
}

// mapChangeBroadcasts are the broadcasts that announce a change to a map's
// tables, a branch's layer or a checkout's files. A kept shadow map is good
// until one of them is sent.
var mapChangeBroadcasts = []string{
	"graph:patch", "graph:snapshot", "classification:updated", "indexing:complete", "delta:ready",
	"branchmaps:changed", "roots:changed", "checkouts:changed",
}

// shadowKeep is the longest a kept shadow map is reused, whatever was sent:
// a change that announces itself late is seen within this long.
const shadowKeep = 8 * time.Second

// keptShadow is a branch's shadow map kept for its agent's next read. Reading
// a large map takes tens of milliseconds a time; an agent reads in bursts.
type keptShadow struct {
	mu        sync.Mutex
	shadow    *db.ShadowMap
	changes   uint64
	opened    time.Time
	idle      *time.Timer
	workspace string
}

func (k *keptShadow) closeLocked() {
	if k.shadow != nil {
		k.shadow.Close()
		k.shadow = nil
	}
	if k.idle != nil {
		k.idle.Stop()
		k.idle = nil
	}
}

func (rt *branchMapRuntime) keptShadowFor(workspaceID string, target *branchTarget) *keptShadow {
	rt.mu.Lock()
	defer rt.mu.Unlock()
	id := workspaceID + "\x00" + target.key + "\x00" + target.root.ID
	kept, ok := rt.shadows[id]
	if !ok {
		kept = &keptShadow{workspace: workspaceID}
		rt.shadows[id] = kept
	}
	return kept
}

// dropShadows closes the kept shadow maps of a project being closed.
func (rt *branchMapRuntime) dropShadows(workspaceID string) {
	rt.mu.Lock()
	delete(rt.mergeErrors, workspaceID)
	kept := []*keptShadow{}
	for id, entry := range rt.shadows {
		if entry.workspace == workspaceID {
			kept = append(kept, entry)
			delete(rt.shadows, id)
		}
	}
	rt.mu.Unlock()
	for _, entry := range kept {
		entry.mu.Lock()
		entry.closeLocked()
		entry.mu.Unlock()
	}
}

// captureLiveBranchEvery captures the live layer at most once per interval.
func (s *Server) captureLiveBranchEvery(sqlDB *sql.DB, workspaceID string, interval time.Duration) {
	s.branchMaps.mu.Lock()
	if time.Since(s.branchMaps.lastCapture[workspaceID]) < interval {
		s.branchMaps.mu.Unlock()
		return
	}
	s.branchMaps.lastCapture[workspaceID] = time.Now()
	s.branchMaps.mu.Unlock()
	if err := s.captureLiveBranch(sqlDB, workspaceID); err != nil {
		log.Printf("[archd] capture branch map for %s: %v", workspaceID, err)
	}
}

func (s *Server) branchLock(workspaceID string) func() {
	s.branchMaps.mu.Lock()
	lock, ok := s.branchMaps.locks[workspaceID]
	if !ok {
		lock = &sync.Mutex{}
		s.branchMaps.locks[workspaceID] = lock
	}
	s.branchMaps.mu.Unlock()
	lock.Lock()
	return lock.Unlock
}

// branchKey names a checkout's branch map: its branch, or for a detached
// HEAD the checkout and full revision. A folder without Git has none.
func branchKey(root db.Root) string {
	if root.HeadCommit != "" && (root.Branch == gitworktree.DetachedBranch || root.Branch == "") {
		return detachedPrefix + root.ID + ":" + root.HeadCommit
	}
	if root.Branch != "" {
		return root.Branch
	}
	return ""
}

func branchTip(repo, key string, roots []db.Root) string {
	if detachedMap(key) || archivedMap(key) || strings.HasPrefix(key, "@base:") {
		if root := checkoutOfRoots(roots, key); root != nil {
			return root.HeadCommit
		}
		return ""
	}
	tip, err := gitworktree.ResolveCommit(repo, "refs/heads/"+key)
	if err != nil {
		return ""
	}
	return tip
}

// branchTips answers branchTip for a pass over many branches from one listing.
func branchTips(repo string, roots []db.Root) func(key string) string {
	var tips map[string]string
	return func(key string) string {
		if detachedMap(key) || archivedMap(key) || strings.HasPrefix(key, "@base:") {
			return branchTip(repo, key, roots)
		}
		if tips == nil {
			listed, err := gitworktree.LocalTips(repo)
			if err != nil {
				return ""
			}
			tips = listed
		}
		return tips[key]
	}
}

func (s *Server) broadcastBranchMaps(workspaceID, branch string) {
	s.hub.Broadcast("branchmaps:changed", map[string]any{"workspaceId": workspaceID, "branch": branch})
}

// Background merges have no HTTP caller to surface a failure.
func (s *Server) reportMapMergeFailure(workspaceID, from string, err error) {
	rt := s.branchMaps
	rt.mu.Lock()
	if rt.mergeErrors[workspaceID] == nil {
		rt.mergeErrors[workspaceID] = map[string]string{}
	}
	changed := rt.mergeErrors[workspaceID][from] != err.Error()
	rt.mergeErrors[workspaceID][from] = err.Error()
	rt.mu.Unlock()
	if changed {
		s.broadcastBranchMaps(workspaceID, from)
	}
}

func (s *Server) broadcastLiveMap(sqlDB *sql.DB, workspaceID string) {
	if snapshot, err := db.GetCanvasSnapshot(sqlDB, workspaceID); err == nil && snapshot != nil {
		s.hub.BroadcastSnapshot(snapshot)
	}
}

// ─── Keeping the live branch's layer on file ──────────────────────────────────

// scheduleBranchCapture captures the live layer once a burst of changes
// settles.
func (s *Server) scheduleBranchCapture(workspaceID string) {
	if workspaceID == "" || s.branchMaps == nil {
		return
	}
	s.branchMaps.mu.Lock()
	defer s.branchMaps.mu.Unlock()
	if timer, ok := s.branchMaps.timers[workspaceID]; ok {
		timer.Reset(400 * time.Millisecond)
		return
	}
	s.branchMaps.timers[workspaceID] = time.AfterFunc(400*time.Millisecond, func() {
		s.branchMaps.mu.Lock()
		delete(s.branchMaps.timers, workspaceID)
		s.branchMaps.mu.Unlock()
		s.mu.RLock()
		sqlDB, open := s.dbs[workspaceID]
		s.mu.RUnlock()
		if !open {
			return
		}
		if err := s.captureLiveBranch(sqlDB, workspaceID); err != nil {
			log.Printf("[archd] capture branch map for %s: %v", workspaceID, err)
		}
	})
}

func (s *Server) captureLiveBranch(sqlDB *sql.DB, workspaceID string) error {
	unlock := s.branchLock(workspaceID)
	defer unlock()
	_, err := s.captureLiveBranchLocked(sqlDB, workspaceID)
	return err
}

// captureLiveBranchLocked records the live map's layer. It does nothing while
// a branch switch is still on its way (the Floor's branch is not the one the
// tables hold), so another branch's code is never captured as this one's map.
func (s *Server) captureLiveBranchLocked(sqlDB *sql.DB, workspaceID string) (bool, error) {
	floor, _, err := s.focusedRoot(sqlDB, workspaceID)
	if err != nil {
		return false, nil
	}
	if err := verifyBindings(sqlDB, floor); err != nil {
		return false, err
	}
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if err != nil || state == nil || state.LiveBranch != branchKey(floor) {
		return false, err
	}
	maps, err := db.GetBranchMaps(sqlDB, workspaceID)
	if err != nil {
		return false, err
	}
	row, ok := maps[state.LiveBranch]
	if !ok {
		return false, nil
	}
	parent := db.MapModel{}
	if row.Parent != "" {
		parent = db.ResolveBranchMap(maps, row.Parent)
	}
	live, observed, err := db.ReadLiveMap(sqlDB, workspaceID, floor.ID)
	if err != nil {
		return false, err
	}
	next := db.CaptureLayer(row.Layer, parent, live, observed, state.Pending)
	if db.SameLayer(next, row.Layer) {
		return false, nil
	}
	rememberMapDependencies(floor, row, next, db.ResolveBranchMap(maps, row.Branch), live)
	row.Layer = next
	if err := db.SaveBranchMap(sqlDB, row); err != nil {
		return false, err
	}
	s.broadcastBranchMaps(workspaceID, row.Branch)
	return true, nil
}

// ─── Switching the live map ───────────────────────────────────────────────────

// ensureBranchMaps keeps the branch maps in step with the checkouts: it gives
// every checkout's branch a map, and when the Floor's branch is not the one
// the live tables hold, writes that branch's map into them.
func (s *Server) ensureBranchMaps(sqlDB *sql.DB, workspaceID string) (bool, error) {
	unlock := s.branchLock(workspaceID)
	defer unlock()
	floor, roots, err := s.focusedRoot(sqlDB, workspaceID)
	if err != nil {
		return false, nil
	}
	if err := verifyBindings(sqlDB, floor); err != nil {
		return false, err
	}
	key := branchKey(floor)
	if key == "" {
		return false, nil
	}
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if err != nil {
		return false, err
	}
	maps, err := db.GetBranchMaps(sqlDB, workspaceID)
	if err != nil {
		return false, err
	}
	if state == nil {
		// The project's map so far becomes its default branch's map.
		// DefaultBranch may name the remote's (origin/main): the map is the
		// local branch's.
		rootBranch := gitworktree.DefaultBranch(floor.Path)
		if remote, local, found := strings.Cut(rootBranch, "/"); found && remote != "" {
			if _, err := gitworktree.ResolveCommit(floor.Path, "refs/heads/"+local); err == nil {
				rootBranch = local
			}
		}
		if rootBranch == "" {
			rootBranch = key
			if detachedMap(key) {
				rootBranch = "@base:" + floor.ID
			}
		}
		live, observed, err := db.ReadLiveMap(sqlDB, workspaceID, floor.ID)
		if err != nil {
			return false, err
		}
		root := db.BranchMap{WorkspaceID: workspaceID, Branch: rootBranch,
			Layer: db.CaptureLayer(nil, db.MapModel{}, live, observed, nil)}
		if err := db.SaveBranchMap(sqlDB, root); err != nil {
			return false, err
		}
		maps[rootBranch] = root
		if key != rootBranch {
			row := db.BranchMap{WorkspaceID: workspaceID, Branch: key, Parent: rootBranch,
				ForkCommit: forkCommit(floor.Path, key, rootBranch, roots)}
			if err := db.SaveBranchMap(sqlDB, row); err != nil {
				return false, err
			}
			maps[key] = row
		}
		state = &db.BranchMapState{WorkspaceID: workspaceID, LiveBranch: key, RootBranch: rootBranch}
		if err := db.SaveBranchMapState(sqlDB, *state); err != nil {
			return false, err
		}
	}
	changed, err := s.reconcileBranchIdentities(sqlDB, workspaceID, floor, roots, state, maps)
	if err != nil {
		return false, err
	}
	if changed {
		state, err = db.GetBranchMapState(sqlDB, workspaceID)
		if err != nil || state == nil {
			return false, err
		}
		maps, err = db.GetBranchMaps(sqlDB, workspaceID)
		if err != nil {
			return false, err
		}
		s.broadcastBranchMaps(workspaceID, key)
	}
	tipOf := branchTips(floor.Path, roots)
	for _, root := range roots {
		other := branchKey(root)
		if other == "" {
			continue
		}
		row, known := maps[other]
		if !known {
			row = s.newBranchMap(floor, roots, maps, state, other, workspaceID)
			if err := db.SaveBranchMap(sqlDB, row); err != nil {
				return false, err
			}
			maps[other] = row
			continue
		}
		// New commits after a merge can bring another set of map changes.
		if row.MergedInto != "" && !detachedMap(other) {
			tip, intoTip := tipOf(other), tipOf(row.MergedInto)
			if tip != "" && intoTip != "" && !gitworktree.IsAncestor(floor.Path, tip, intoTip) {
				row.MergedInto, row.MergedAt = "", 0
				if base, err := gitworktree.MergeBase(floor.Path, tip, intoTip); err == nil {
					row.ForkCommit = base
				}
				if err := db.SaveBranchMap(sqlDB, row); err != nil {
					return false, err
				}
				maps[other] = row
			}
		}
	}
	if state.LiveBranch == key {
		return false, nil
	}
	ctx := context.Background()
	conn, err := sqlDB.Conn(ctx)
	if err != nil {
		return false, err
	}
	result, err := db.MaterializeMap(ctx, conn, workspaceID, floor.ID, db.ResolveBranchMap(maps, key))
	conn.Close()
	if err != nil {
		return false, err
	}
	log.Printf("[archd] the Floor shows %s's map (was %s)", key, state.LiveBranch)
	state.LiveBranch, state.Pending = key, result.Pending
	if err := db.SaveBranchMapState(sqlDB, *state); err != nil {
		return false, err
	}
	s.broadcastLiveMap(sqlDB, workspaceID)
	s.broadcastBranchMaps(workspaceID, key)
	return true, nil
}

// newBranchMap starts a branch's map over the branch it was most likely cut
// from: the known branch whose merge base with it is closest to its tip.
func (s *Server) newBranchMap(
	floor db.Root, roots []db.Root, maps map[string]db.BranchMap, state *db.BranchMapState, key, workspaceID string,
) db.BranchMap {
	rootBranch := state.RootBranch
	row := db.BranchMap{WorkspaceID: workspaceID, Branch: key, Parent: rootBranch}
	if detachedMap(key) {
		row.ForkCommit = branchTip(floor.Path, key, roots)
		return row
	}
	if root := checkoutOfRoots(roots, key); root != nil {
		if checkout, err := gitworktree.Locate(root.Path); err == nil {
			origin := checkout.ReadBranchOrigin(key)
			row.Origin = origin.ID
			if key != rootBranch {
				if parent := creationParent(checkout, row, origin, maps); parent != "" {
					row.Parent, row.ForkCommit = parent, origin.Commit
					return row
				}
			}
		}
	}
	if key == rootBranch {
		row.Parent = ""
		return row
	}
	tip := branchTip(floor.Path, key, roots)
	if tip == "" {
		return row
	}
	best, bestDistance := rootBranch, -1
	if rootTip := branchTip(floor.Path, rootBranch, roots); rootTip != "" {
		if base, err := gitworktree.MergeBase(floor.Path, tip, rootTip); err == nil {
			bestDistance = gitworktree.CountCommits(floor.Path, base, tip)
			row.ForkCommit = base
		}
	}
	candidates := make([]string, 0, len(maps))
	for name, candidate := range maps {
		if name == key || name == rootBranch || detachedMap(name) || archivedMap(name) || candidate.MergedInto != "" || candidate.Dismissed ||
			descendsFrom(maps, name, key) {
			continue
		}
		candidates = append(candidates, name)
	}
	sort.Strings(candidates)
	for _, name := range candidates {
		candidateTip := branchTip(floor.Path, name, roots)
		if candidateTip == "" {
			continue
		}
		base, err := gitworktree.MergeBase(floor.Path, tip, candidateTip)
		if err != nil {
			continue
		}
		distance := gitworktree.CountCommits(floor.Path, base, tip)
		// Without creation evidence, equal distances cannot identify a
		// parent. Keep the project base rather than picking by name.
		if distance >= 0 && distance == bestDistance && best != rootBranch {
			best = rootBranch
			row.ForkCommit = forkCommit(floor.Path, key, rootBranch, roots)
		}
		closer := distance < bestDistance
		if distance >= 0 && (bestDistance < 0 || closer) {
			best, bestDistance, row.ForkCommit = name, distance, base
		}
	}
	row.Parent = best
	return row
}

func forkCommit(repo, key, parent string, roots []db.Root) string {
	tip, parentTip := branchTip(repo, key, roots), branchTip(repo, parent, roots)
	if tip == "" || parentTip == "" {
		return tip
	}
	base, err := gitworktree.MergeBase(repo, tip, parentTip)
	if err != nil {
		return tip
	}
	return base
}

// descendsFrom reports whether branch's map is built on ancestor's.
func descendsFrom(maps map[string]db.BranchMap, branch, ancestor string) bool {
	seen := map[string]bool{}
	for current := branch; current != "" && !seen[current]; current = maps[current].Parent {
		if current == ancestor {
			return true
		}
		seen[current] = true
	}
	return false
}

// applyPendingBranchFiles places files that a branch switch brought in once
// the index has them.
func (s *Server) applyPendingBranchFiles(sqlDB *sql.DB, workspaceID string) {
	unlock := s.branchLock(workspaceID)
	defer unlock()
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if err != nil || state == nil || len(state.Pending) == 0 {
		return
	}
	floor, _, err := s.focusedRoot(sqlDB, workspaceID)
	if err != nil || branchKey(floor) != state.LiveBranch {
		return
	}
	left, changed, err := db.ApplyPendingFiles(sqlDB, workspaceID, floor.ID, state.Pending)
	if err != nil {
		log.Printf("[archd] place files after a branch switch: %v", err)
		return
	}
	state.Pending = left
	if err := db.SaveBranchMapState(sqlDB, *state); err != nil {
		log.Printf("[archd] save branch map state: %v", err)
	}
	if changed {
		s.broadcastLiveMap(sqlDB, workspaceID)
	}
}

// ─── Another branch's map, for an agent working there ─────────────────────────

type branchTarget struct {
	key   string
	root  db.Root
	floor db.Root
}

// An omitted working folder deliberately targets the Floor. A supplied
// folder must resolve positively before an edit can use either map; `strict`
// also checks that the folder still holds the branch the project recorded.
func (s *Server) branchTargetFor(sqlDB *sql.DB, workspaceID, cwd string, strict bool) (*branchTarget, error) {
	if cwd == "" {
		return nil, nil
	}
	if strict {
		info, err := os.Stat(cwd)
		if err != nil || !filepath.IsAbs(cwd) || !info.IsDir() {
			return nil, errors.New("the working folder is unavailable. Reopen the intended checkout and try again")
		}
	}
	root, found, err := resolveWorkspaceRootForCwd(sqlDB, workspaceID, cwd)
	if err != nil {
		return nil, err
	}
	if !found {
		return nil, errors.New("the working folder is outside the project's active checkouts")
	}
	floor, _, err := s.focusedRoot(sqlDB, workspaceID)
	if err != nil {
		return nil, err
	}
	if strict {
		if err := verifyBindings(sqlDB, root); err != nil {
			return nil, err
		}
	}
	if root.ID == floor.ID && (!strict || branchKey(root) == "") {
		return nil, nil
	}
	key := branchKey(root)
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if err != nil {
		return nil, err
	}
	if key == "" || state == nil || state.LiveBranch != branchKey(floor) {
		return nil, errors.New("the checkout and its map are still switching. Try again once the map is ready")
	}
	if strict {
		checkout, err := gitworktree.Locate(root.Path)
		if err != nil {
			return nil, errors.New("the target checkout is no longer available")
		}
		head, err := checkout.ReadHead()
		if err != nil || head.Branch != root.Branch || (head.Branch == gitworktree.DetachedBranch && head.Commit != root.HeadCommit) {
			return nil, errors.New("the target checkout changed. Wait for its map to load and try again")
		}
	}
	if key == state.LiveBranch {
		return nil, nil
	}
	return &branchTarget{key: key, root: root, floor: floor}, nil
}

// namedBranchTarget finds another branch's map by the branch's name, for an
// agent comparing its work with others'. It never settles for a different
// map: a branch no open checkout is on is an error that names those that are.
func (s *Server) namedBranchTarget(sqlDB *sql.DB, workspaceID, branch string) (*branchTarget, error) {
	roots, err := db.GetActiveRoots(sqlDB, workspaceID)
	if err != nil {
		return nil, err
	}
	var open []string
	for _, root := range roots {
		if root.Branch == "" || root.Branch == gitworktree.DetachedBranch {
			continue
		}
		if root.Branch == branch {
			return s.branchTargetFor(sqlDB, workspaceID, root.Path, true)
		}
		open = append(open, root.Branch)
	}
	if len(open) == 0 {
		return nil, errors.New("this project has no branches whose maps can be read by name")
	}
	sort.Strings(open)
	return nil, fmt.Errorf("no open checkout is on branch %q. Branches with a map to read: %s", branch, strings.Join(open, ", "))
}

// shadowFor opens a shadow map holding the target branch's map and its files.
func (s *Server) shadowFor(ctx context.Context, sqlDB *sql.DB, workspaceID string, target *branchTarget) (*db.ShadowMap, map[string]db.BranchMap, uint64, error) {
	// The branch may be built on the live map: read that as it is this moment.
	if _, err := s.captureLiveBranchLocked(sqlDB, workspaceID); err != nil {
		return nil, nil, 0, err
	}
	// Capture can announce the very change this read will include. Only
	// later broadcasts, including any while building, invalidate the result.
	changes := s.hub.Changes()
	maps, err := db.GetBranchMaps(sqlDB, workspaceID)
	if err != nil {
		return nil, nil, 0, err
	}
	if _, ok := maps[target.key]; !ok {
		return nil, nil, 0, fmt.Errorf("branch %s has no map yet", target.key)
	}
	shadow, err := s.openBranchShadow(ctx, sqlDB, workspaceID, target, maps)
	return shadow, maps, changes, err
}

func (s *Server) openBranchShadow(ctx context.Context, sqlDB *sql.DB, workspaceID string, target *branchTarget, maps map[string]db.BranchMap) (*db.ShadowMap, error) {
	files := db.ShadowFiles{Root: target.root.Path}
	if target.root.ID != target.floor.ID {
		// Read only this checkout. A full status snapshot inspects every
		// worktree and may still describe the previous branch at this path.
		// The shadow needs path changes, not the Floor's system labels.
		overlay, _, err := checkoutOverlay(target.floor, nil, target.root, nil)
		if err != nil {
			return nil, fmt.Errorf("read %s's checkout: %w", target.key, err)
		}
		for _, file := range overlay {
			switch file.Change {
			case overlayAdded:
				files.Added = append(files.Added, file.Path)
			case overlayDeleted:
				files.Deleted = append(files.Deleted, file.Path)
			}
		}
	}
	return db.OpenShadowMap(ctx, sqlDB, workspaceID, target.floor.ID, db.ResolveBranchMap(maps, target.key), files)
}

// applyBranchMeaning applies an agent's edits to its own branch's map.
func (s *Server) applyBranchMeaning(
	sqlDB *sql.DB, workspaceID string, target *branchTarget, actor db.MeaningActor, edits []db.MeaningEdit,
) (db.MeaningResult, error) {
	return s.onBranchMap(sqlDB, workspaceID, target, func(on *db.MeaningTarget) (db.MeaningResult, error) {
		return db.ApplyMeaningEditsOn(sqlDB, on, workspaceID, actor, edits)
	})
}

// onBranchMap runs a meaning change on another branch's map. The caller
// holds the branch lock from target selection through persistence.
func (s *Server) onBranchMap(
	sqlDB *sql.DB, workspaceID string, target *branchTarget, change func(*db.MeaningTarget) (db.MeaningResult, error),
) (db.MeaningResult, error) {
	ctx := context.Background()
	shadow, maps, _, err := s.shadowFor(ctx, sqlDB, workspaceID, target)
	if err != nil {
		return db.MeaningResult{}, err
	}
	defer shadow.Close()
	result, err := change(&db.MeaningTarget{Shadow: shadow, RootID: target.root.ID, Branch: target.key})
	if err != nil {
		return result, err
	}
	if err := s.storeShadowLayer(sqlDB, workspaceID, target, shadow, maps); err != nil {
		return result, err
	}
	return result, nil
}

// undoGroup is the edits to undo on one map; a nil target is the live map.
type undoGroup struct {
	target *branchTarget
	ids    []int64
}

// undoGroups sorts edits by the map each was made on. An edit made on
// another branch's map is undone there; one whose branch has merged is undone
// on the live map, which the merge brought it into.
func (s *Server) undoGroups(sqlDB *sql.DB, workspaceID string, ids []int64) ([]undoGroup, error) {
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if err != nil || state == nil || len(ids) == 0 {
		return []undoGroup{{ids: ids}}, err
	}
	maps, err := db.GetBranchMaps(sqlDB, workspaceID)
	if err != nil {
		return nil, err
	}
	placeholders := strings.TrimSuffix(strings.Repeat("?,", len(ids)), ",")
	args := []any{workspaceID}
	for _, id := range ids {
		args = append(args, id)
	}
	rows, err := sqlDB.Query(`SELECT id, COALESCE(root_id, ''), COALESCE(branch, '')
		FROM structural_events WHERE workspace_id = ? AND id IN (`+placeholders+`)`, args...)
	if err != nil {
		return nil, err
	}
	type made struct {
		id           int64
		root, branch string
	}
	events := []made{}
	for rows.Next() {
		var ev made
		if err := rows.Scan(&ev.id, &ev.root, &ev.branch); err != nil {
			rows.Close()
			return nil, err
		}
		events = append(events, ev)
	}
	rows.Close()
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if len(events) != len(ids) {
		// The undo itself says which are not in this project.
		return []undoGroup{{ids: ids}}, nil
	}
	roots, err := db.GetRoots(sqlDB, workspaceID)
	if err != nil {
		return nil, err
	}
	floor, _, floorErr := s.focusedRoot(sqlDB, workspaceID)
	live := undoGroup{}
	byKey := map[string]*undoGroup{}
	order := []string{}
	for _, ev := range events {
		key := ev.branch
		if key == "" && ev.root != "" {
			key = "@" + ev.root
		}
		row, known := maps[key]
		if archivedMap(key) || (detachedMap(key) && !known) {
			return nil, fmt.Errorf("%w: this edit belongs to a previous map and cannot be undone here", db.ErrMeaningEdit)
		}
		if key == "" || key == state.LiveBranch || !known || row.MergedInto != "" {
			live.ids = append(live.ids, ev.id)
			continue
		}
		if row.Dismissed {
			return nil, fmt.Errorf("%w: this edit was made on %s's map, which was set aside, so no map shows it", db.ErrMeaningEdit, key)
		}
		if group, ok := byKey[key]; ok {
			group.ids = append(group.ids, ev.id)
			continue
		}
		// The checkout on that branch now: the one the edit was made in if it
		// still is, otherwise any other.
		var on *db.Root
		for i := range roots {
			if roots[i].IsActive && branchKey(roots[i]) == key && (on == nil || roots[i].ID == ev.root) {
				on = &roots[i]
			}
		}
		if on == nil || floorErr != nil {
			return nil, fmt.Errorf("%w: this edit was made on %s's map, and no checkout is on %s now; check it out to undo the edit", db.ErrMeaningEdit, key, key)
		}
		byKey[key] = &undoGroup{target: &branchTarget{key: key, root: *on, floor: floor}, ids: []int64{ev.id}}
		order = append(order, key)
	}
	groups := []undoGroup{}
	for _, key := range order {
		groups = append(groups, *byKey[key])
	}
	if len(live.ids) > 0 {
		groups = append(groups, live)
	}
	return groups, nil
}

func (s *Server) storeShadowLayer(sqlDB *sql.DB, workspaceID string, target *branchTarget, shadow *db.ShadowMap, maps map[string]db.BranchMap) error {
	key := target.key
	after, observed, err := shadow.Read()
	if err != nil {
		return err
	}
	row := maps[key]
	parent := db.MapModel{}
	if row.Parent != "" {
		parent = db.ResolveBranchMap(maps, row.Parent)
	}
	next := db.CaptureLayer(row.Layer, parent, after, observed, nil)
	rememberMapDependencies(target.root, row, next, db.ResolveBranchMap(maps, key), after)
	row.Layer = next
	if err := db.SaveBranchMap(sqlDB, row); err != nil {
		return err
	}
	maps[key] = row
	if err := s.refreshLiveIfBuiltOn(sqlDB, workspaceID, key, maps); err != nil {
		return err
	}
	s.broadcastBranchMaps(workspaceID, key)
	return nil
}

// refreshLiveIfBuiltOn rewrites the live map when a branch it is built on
// changed (a change to main's map while a feature branch is on the Floor).
func (s *Server) refreshLiveIfBuiltOn(sqlDB *sql.DB, workspaceID, changed string, maps map[string]db.BranchMap) error {
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if err != nil || state == nil || state.LiveBranch == changed || !descendsFrom(maps, state.LiveBranch, changed) {
		return err
	}
	floor, _, err := s.focusedRoot(sqlDB, workspaceID)
	if err != nil {
		return nil
	}
	ctx := context.Background()
	conn, err := sqlDB.Conn(ctx)
	if err != nil {
		return err
	}
	defer conn.Close()
	result, err := db.MaterializeMap(ctx, conn, workspaceID, floor.ID, db.ResolveBranchMap(maps, state.LiveBranch))
	if err != nil {
		return err
	}
	state.Pending = result.Pending
	if err := db.SaveBranchMapState(sqlDB, *state); err != nil {
		return err
	}
	if result.Changed {
		s.broadcastLiveMap(sqlDB, workspaceID)
	}
	return nil
}

// queryBranchMap runs a read-only query against an agent's branch's map.
func (s *Server) queryBranchMap(sqlDB *sql.DB, workspaceID string, target *branchTarget, query string, params []any) ([]map[string]any, error) {
	ctx := context.Background()
	kept := s.branchMaps.keptShadowFor(workspaceID, target)
	kept.mu.Lock()
	defer kept.mu.Unlock()
	if kept.shadow == nil || kept.changes != s.hub.Changes() || time.Since(kept.opened) > shadowKeep {
		kept.closeLocked()
		unlock := s.branchLock(workspaceID)
		shadow, _, changes, err := s.shadowFor(ctx, sqlDB, workspaceID, target)
		unlock()
		if err != nil {
			return nil, err
		}
		kept.shadow, kept.changes, kept.opened = shadow, changes, time.Now()
	}
	// Closed when the agent stops reading, so the connection goes back.
	if kept.idle != nil {
		kept.idle.Stop()
	}
	kept.idle = time.AfterFunc(shadowKeep, func() {
		kept.mu.Lock()
		defer kept.mu.Unlock()
		kept.closeLocked()
	})
	rows, err := kept.shadow.Conn.QueryContext(ctx, query, params...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	return scanQueryRows(rows)
}

func scanQueryRows(rows *sql.Rows) ([]map[string]any, error) {
	cols, err := rows.Columns()
	if err != nil {
		return nil, err
	}
	result := []map[string]any{}
	for rows.Next() {
		columns := make([]any, len(cols))
		pointers := make([]any, len(cols))
		for i := range columns {
			pointers[i] = &columns[i]
		}
		if err := rows.Scan(pointers...); err != nil {
			return nil, err
		}
		row := make(map[string]any, len(cols))
		for i, name := range cols {
			if bytes, ok := columns[i].([]byte); ok {
				row[name] = string(bytes)
			} else {
				row[name] = columns[i]
			}
		}
		result = append(result, row)
	}
	return result, rows.Err()
}

// ─── Merging ──────────────────────────────────────────────────────────────────

type branchMergeResult struct {
	From      string `json:"from"`
	Into      string `json:"into"`
	Applied   int    `json:"applied"`
	Conflicts int    `json:"conflicts"`
	// EventIDs are the edits it recorded, for Undo.
	EventIDs []int64 `json:"eventIds,omitempty"`
	waiting  []string
}

// mergeBranchMap brings a branch's map changes into another branch's map.
func (s *Server) mergeBranchMap(sqlDB *sql.DB, workspaceID, from, into string) (branchMergeResult, error) {
	return s.mergeMap(sqlDB, workspaceID, from, into, nil)
}

func (s *Server) mergeMap(sqlDB *sql.DB, workspaceID, from, into string, evidence *mapMergeEvidence) (branchMergeResult, error) {
	unlock := s.branchLock(workspaceID)
	defer unlock()
	result := branchMergeResult{From: from, Into: into}
	if _, err := s.captureLiveBranchLocked(sqlDB, workspaceID); err != nil {
		return result, err
	}
	maps, err := db.GetBranchMaps(sqlDB, workspaceID)
	if err != nil {
		return result, err
	}
	fromRow, ok := maps[from]
	if !ok {
		return result, fmt.Errorf("%s has no map", from)
	}
	if into == "" {
		state, err := db.GetBranchMapState(sqlDB, workspaceID)
		if err != nil {
			return result, err
		}
		if floor, roots, err := s.focusedRoot(sqlDB, workspaceID); err == nil && state != nil {
			into = mergeDestination(floor.Path, maps, *state, from, branchTips(floor.Path, roots))
		}
		result.Into = into
	}
	if _, ok := maps[into]; !ok || into == from {
		return result, fmt.Errorf("cannot merge %s's map into %q", from, into)
	}
	if descendsFrom(maps, into, from) {
		return result, fmt.Errorf("%s is built on %s's map", into, from)
	}
	before := db.ResolveBranchMap(maps, into)
	// From here on the branch's map is what it changes over the target's.
	fromRow.Layer = db.JoinSameSystems(db.LayerOver(maps, from, into), before)
	maps[from] = fromRow
	layer := fromRow.Layer
	var deferred db.MapLayer
	if evidence != nil {
		roots, err := db.GetActiveRoots(sqlDB, workspaceID)
		if err != nil {
			return result, err
		}
		layer, deferred, result.waiting, err = evidence.split(roots, fromRow, maps[into])
		if err != nil || (len(deferred) > 0 && len(layer) == 0) {
			return result, err
		}
	}
	if err := db.AcceptIndexedFiles(sqlDB, workspaceID, into, layer, before); err != nil {
		return result, err
	}
	plan := db.PlanMapMerge(layer, before)
	// A saved choice must keep both sides until it is settled. Leave the
	// entire proposal intact if a partial merge would also create clashes.
	if len(deferred) > 0 && len(plan.Conflicts) > 0 {
		return result, nil
	}
	outstanding, err := openMapConflicts(sqlDB, workspaceID, into, maps)
	if err != nil {
		return result, err
	}
	// A choice covers an entire system even when the changes touch
	// different fields. Leave an overlapping incoming branch unmerged.
	held := map[string]string{}
	for _, c := range outstanding {
		held[mapSubject(c.Key)] = c.From
	}
	for key := range fromRow.Layer {
		if previous := held[mapSubject(key)]; previous != "" {
			return result, fmt.Errorf("resolve the pending map changes from %s before merging %s", previous, from)
		}
	}
	result.Conflicts = len(plan.Conflicts)
	result.Applied, _, err = s.commitMapChanges(sqlDB, workspaceID, db.MapMergeWrite{
		From: from, Into: into, Maps: maps, Plan: plan, Deferred: deferred,
	}, evidence)
	return result, err
}

// mergedDestination is the nearest map below a branch's own whose branch
// holds its commit. The parent is only where the branch was made: a session
// starts on a branch of its own, and its work often goes past that one.
func mergedDestination(repo string, maps map[string]db.BranchMap, branch, tip string, tipOf func(string) string) string {
	seen := map[string]bool{branch: true}
	for at := maps[branch].Parent; at != "" && !seen[at]; at = maps[at].Parent {
		seen[at] = true
		row, known := maps[at]
		if !known {
			return ""
		}
		// A map that already came in, or was set aside, passes nothing on.
		if detachedMap(at) || archivedMap(at) || row.MergedInto != "" || row.Dismissed {
			continue
		}
		if into := tipOf(at); into != "" && gitworktree.IsAncestor(repo, tip, into) {
			return at
		}
	}
	return ""
}

// mergeDestination is where a branch's map goes when nobody names a place:
// the branch that got its code, else the map on the Floor when the branch
// builds on it, else its parent or the project's own map.
func mergeDestination(repo string, maps map[string]db.BranchMap, state db.BranchMapState, branch string, tipOf func(string) string) string {
	if tip := tipOf(branch); tip != "" && !detachedMap(branch) && !archivedMap(branch) && tip != maps[branch].ForkCommit {
		if into := mergedDestination(repo, maps, branch, tip, tipOf); into != "" {
			return into
		}
	}
	if branch != state.LiveBranch && descendsFrom(maps, branch, state.LiveBranch) {
		return state.LiveBranch
	}
	if parent := maps[branch].Parent; parent != "" {
		return parent
	}
	if archivedMap(branch) {
		return state.RootBranch
	}
	return ""
}

func mapSubject(key string) string {
	if id, _, ok := db.MapKeySystem(key); ok {
		return "s/" + id
	}
	return key
}

// commitMapChanges runs under the workspace branch lock. Never publish
// edits until the journal, layers and review state have all committed.
func (s *Server) commitMapChanges(sqlDB *sql.DB, workspaceID string, write db.MapMergeWrite, evidence *mapMergeEvidence) (int, []int64, error) {
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if err != nil {
		return 0, nil, err
	}
	floor, _, err := s.focusedRoot(sqlDB, workspaceID)
	if err != nil {
		return 0, nil, err
	}
	if state == nil || state.LiveBranch != branchKey(floor) {
		return 0, nil, errors.New("wait for the branch map to finish switching")
	}
	write.RootID = floor.ID
	var target *db.MeaningTarget
	if write.Into != state.LiveBranch {
		branch := &branchTarget{key: write.Into, floor: floor, root: floor}
		if root := checkoutOf(sqlDB, workspaceID, write.Into); root != nil {
			branch.root = *root
		}
		shadow, err := s.openBranchShadow(context.Background(), sqlDB, workspaceID, branch, write.Maps)
		if err != nil {
			return 0, nil, err
		}
		defer shadow.Close()
		target = &db.MeaningTarget{Shadow: shadow, RootID: branch.root.ID, Branch: write.Into}
	}
	if evidence != nil {
		if err := evidence.verify(write.Maps[write.From], write.Maps[write.Into]); err != nil {
			return 0, nil, err
		}
	}
	result, applied, err := db.ApplyMapMerge(sqlDB, workspaceID, target, write)
	if err != nil {
		return 0, nil, fmt.Errorf("map changes were not applied: %w", err)
	}
	eventIDs := []int64{}
	for _, change := range result.Changes {
		eventIDs = append(eventIDs, change.EventIDs...)
	}
	if len(write.Resolved) == 0 && len(write.Deferred) == 0 {
		s.branchMaps.mu.Lock()
		delete(s.branchMaps.mergeErrors[workspaceID], write.From)
		s.branchMaps.mu.Unlock()
	}
	s.broadcastBranchMaps(workspaceID, write.Into)
	if target != nil {
		if err := s.refreshLiveIfBuiltOn(sqlDB, workspaceID, write.Into, write.Maps); err != nil {
			return applied, eventIDs, fmt.Errorf("map saved, but the Floor could not refresh: %w", err)
		}
	} else if len(result.Changes) > 0 {
		s.broadcastMeaning(sqlDB, workspaceID, result)
	}
	return applied, eventIDs, nil
}

func checkoutOf(sqlDB *sql.DB, workspaceID, key string) *db.Root {
	roots, err := db.GetActiveRoots(sqlDB, workspaceID)
	if err != nil {
		return nil
	}
	return checkoutOfRoots(roots, key)
}

// detectBranchMerges notices branches whose commits have reached a branch
// their map is built on, directly or through others (a merge in a terminal, by an agent, or a pull of a
// merged pull request) and brings their maps in. Squash merges and rebases
// leave no such trail; those branches show as gone, and the person decides.
func (s *Server) detectBranchMerges(sqlDB *sql.DB, workspaceID string) {
	s.branchMaps.mu.Lock()
	if time.Since(s.branchMaps.lastDetect[workspaceID]) < 10*time.Second {
		s.branchMaps.mu.Unlock()
		return
	}
	s.branchMaps.lastDetect[workspaceID] = time.Now()
	s.branchMaps.mu.Unlock()
	floor, roots, err := s.focusedRoot(sqlDB, workspaceID)
	if err != nil || branchKey(floor) == "" {
		if err == nil && floor.IsPrimary && len(s.cachedNestedRepositories(floor)) > 0 {
			s.mu.RLock()
			syncing := s.rootSyncing[floor.ID]
			s.mu.RUnlock()
			if syncing {
				return
			}
			unlock := s.branchLock(workspaceID)
			defer unlock()
			if err := s.mergeNestedLocked(sqlDB, floor); err != nil {
				log.Printf("api: retry nested merge: %v", err)
			}
		}
		return
	}
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if err != nil || state == nil {
		return
	}
	maps, err := db.GetBranchMaps(sqlDB, workspaceID)
	if err != nil {
		return
	}
	names := make([]string, 0, len(maps))
	for name := range maps {
		names = append(names, name)
	}
	sort.Strings(names)
	tipOf := branchTips(floor.Path, roots)
	for _, name := range names {
		row := maps[name]
		if name == state.RootBranch || row.Parent == "" || row.MergedInto != "" || row.Dismissed ||
			len(row.Layer) == 0 || detachedMap(name) || archivedMap(name) {
			continue
		}
		tip := tipOf(name)
		if tip == "" || tip == row.ForkCommit {
			continue
		}
		into := mergedDestination(floor.Path, maps, name, tip, tipOf)
		if into == "" {
			continue
		}
		// The ref can be replaced between the last watcher pass and this
		// poll. Never use a new lifetime's Git ancestry to merge an old map.
		checkout, err := gitworktree.Locate(floor.Path)
		if err != nil || replacedBranch(row, checkout.ReadBranchOrigin(name)) ||
			replacedBranch(maps[into], checkout.ReadBranchOrigin(into)) {
			continue
		}
		evidence := &mapMergeEvidence{checkout: checkout, source: tip, target: tipOf(into)}
		result, err := s.mergeMap(sqlDB, workspaceID, name, into, evidence)
		if err != nil {
			s.reportMapMergeFailure(workspaceID, name, err)
			log.Printf("[archd] merge %s's map into %s: %v", name, into, err)
		} else if len(result.waiting) > 0 {
			s.reportMapMergeFailure(workspaceID, name, errors.New(waitingForCode(result.waiting)))
		}
	}
}

// ─── Endpoints ────────────────────────────────────────────────────────────────

type branchMapSummary struct {
	Revision   string `json:"revision,omitempty"`
	Branch     string `json:"branch"`
	Parent     string `json:"parent"`
	MergedInto string `json:"mergedInto,omitempty"`
	MergedAt   int64  `json:"mergedAt,omitempty"`
	Dismissed  bool   `json:"dismissed,omitempty"`
	// Gone marks a branch Git no longer has whose map changes were never
	// brought in: squash merged, rebased or deleted.
	Gone       bool   `json:"gone,omitempty"`
	MergeError string `json:"mergeError,omitempty"`
	// Into is where bringing the map in puts it, for a branch that is gone
	// or waiting.
	Into string `json:"into,omitempty"`
	// RootIDs are the checkouts on this branch.
	RootIDs []string `json:"rootIds"`
	// Systems are the live map's systems this branch's map changes, and
	// Created the systems it adds; Files counts files it places differently.
	Systems []string          `json:"systems"`
	Created []string          `json:"created"`
	Files   int               `json:"files"`
	Renamed map[string]string `json:"renamed,omitempty"`
}

type branchMapConflictGroup struct {
	Into string `json:"into"`
	From string `json:"from"`
	// Subject is what the clash is about: "system" or "file", with its ID or
	// path and a label to show.
	Subject  string   `json:"subject"`
	ID       string   `json:"id"`
	Label    string   `json:"label"`
	Keys     []string `json:"keys"`
	Ours     string   `json:"ours"`
	Theirs   string   `json:"theirs"`
	Revision string   `json:"revision"`
	// For a file, the system each side puts it in; "" is none.
	OursID   string `json:"oursId,omitempty"`
	TheirsID string `json:"theirsId,omitempty"`
	values   []db.BranchMapConflict
}

func (s *Server) handleBranchMaps(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.NotFound(w, r)
		return
	}
	workspaceID := r.URL.Query().Get("workspace")
	sqlDB, err := s.dbFor(workspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	unlock := s.branchLock(workspaceID)
	defer unlock()
	if _, err := s.captureLiveBranchLocked(sqlDB, workspaceID); err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if state == nil {
		if floor, _, err := s.focusedRoot(sqlDB, workspaceID); err == nil && branchKey(floor) == "" && len(s.cachedNestedRepositories(floor)) > 0 {
			view, err := s.nestedMapView(sqlDB, floor)
			if err != nil {
				jsonError(w, err.Error(), http.StatusConflict)
				return
			}
			jsonOK(w, view)
			return
		}
		jsonOK(w, map[string]any{"enabled": false, "branches": []any{}, "conflicts": []any{}})
		return
	}
	maps, err := db.GetBranchMaps(sqlDB, workspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	floor, roots, _ := s.focusedRoot(sqlDB, workspaceID)
	live := db.ResolveBranchMap(maps, state.LiveBranch)
	byBranch := map[string][]string{}
	for _, root := range roots {
		if key := branchKey(root); key != "" {
			byBranch[key] = append(byBranch[key], root.ID)
		}
	}
	summaries := []branchMapSummary{}
	var tips map[string]string
	names := make([]string, 0, len(maps))
	for name := range maps {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		row := maps[name]
		summary := branchMapSummary{
			Branch: name, Parent: row.Parent, MergedInto: row.MergedInto, MergedAt: row.MergedAt,
			Dismissed: row.Dismissed, RootIDs: byBranch[name], Systems: []string{}, Created: []string{},
		}
		if !row.Dismissed && row.MergedInto == "" && len(row.Layer) > 0 {
			s.branchMaps.mu.Lock()
			summary.MergeError = s.branchMaps.mergeErrors[workspaceID][name]
			s.branchMaps.mu.Unlock()
		}
		if summary.RootIDs == nil {
			summary.RootIDs = []string{}
		}
		if name != state.RootBranch {
			touched, created, files, renamed := layerTouches(row.Layer, live)
			summary.Systems, summary.Created, summary.Files, summary.Renamed = touched, created, files, renamed
		}
		if name != state.RootBranch && !row.Dismissed && row.MergedInto == "" && len(row.Layer) > 0 &&
			!detachedMap(name) && floor.Path != "" && len(byBranch[name]) == 0 {
			if !archivedMap(name) && tips == nil {
				tips, err = gitworktree.LocalTips(floor.Path)
				if err != nil {
					jsonError(w, err.Error(), http.StatusInternalServerError)
					return
				}
			}
			if archivedMap(name) || tips[name] == "" {
				summary.Gone = true
				if !archivedMap(name) && row.Origin != absentOrigin {
					if err := db.SetBranchOrigin(sqlDB, workspaceID, name, absentOrigin); err != nil {
						jsonError(w, err.Error(), http.StatusInternalServerError)
						return
					}
				}
			}
		}
		if summary.Gone || summary.MergeError != "" {
			summary.Into = mergeDestination(floor.Path, maps, *state, name, branchTips(floor.Path, roots))
		}
		summaries = append(summaries, summary)
	}
	conflicts, err := openMapConflicts(sqlDB, workspaceID, "", maps)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	jsonOK(w, map[string]any{
		"enabled": true, "live": state.LiveBranch, "root": state.RootBranch,
		"branches": summaries, "conflicts": groupConflicts(conflicts, maps),
	})
}

// layerTouches lists the live map's systems a branch's layer changes.
func layerTouches(layer db.MapLayer, live db.MapModel) (touched, created []string, files int, renamed map[string]string) {
	touchedSet, createdSet := map[string]bool{}, map[string]bool{}
	renamed = map[string]string{}
	for key, entry := range layer {
		if live[key] == entry.To {
			continue
		}
		if _, ok := db.MapKeyFile(key); ok {
			files++
			for _, id := range []string{db.MapFileSystem(entry.To), db.MapFileSystem(live[key])} {
				if id != "" && live[mapExistsKey(id)] != "" {
					touchedSet[id] = true
				}
			}
			continue
		}
		id, field, ok := db.MapKeySystem(key)
		if !ok {
			continue
		}
		if live[mapExistsKey(id)] == "" {
			if field == "exists" && entry.To != "" {
				createdSet[id] = true
			}
			continue
		}
		touchedSet[id] = true
		if field == "name" && entry.To != "" {
			renamed[id] = entry.To
		}
	}
	for id := range touchedSet {
		touched = append(touched, id)
	}
	for id := range createdSet {
		created = append(created, id)
	}
	sort.Strings(touched)
	sort.Strings(created)
	if touched == nil {
		touched = []string{}
	}
	if created == nil {
		created = []string{}
	}
	return touched, created, files, renamed
}

func mapExistsKey(id string) string { return "s/" + id + "/exists" }

// openMapConflicts are the clashes still to settle. One whose sides now agree,
// because someone made the target's map say what the branch's did, is settled:
// it is forgotten here rather than left asking about nothing.
func openMapConflicts(sqlDB *sql.DB, workspaceID, into string, maps map[string]db.BranchMap) ([]db.BranchMapConflict, error) {
	conflicts, err := db.GetBranchMapConflicts(sqlDB, workspaceID, into)
	if err != nil || len(conflicts) == 0 {
		return conflicts, err
	}
	differs := map[string]bool{}
	for _, group := range groupConflicts(conflicts, maps) {
		_, haveInto := maps[group.Into]
		_, haveFrom := maps[group.From]
		for _, c := range group.values {
			if !haveInto || !haveFrom || c.Ours != c.Theirs {
				differs[group.Into+"\x00"+mapSubject(c.Key)] = true
			}
		}
	}
	open := []db.BranchMapConflict{}
	agreed := map[string][]string{}
	for _, c := range conflicts {
		if differs[c.Into+"\x00"+mapSubject(c.Key)] {
			open = append(open, c)
		} else {
			agreed[c.Into] = append(agreed[c.Into], c.Key)
		}
	}
	for branch, keys := range agreed {
		if err := db.DeleteBranchMapConflicts(sqlDB, workspaceID, branch, keys); err != nil {
			return nil, err
		}
	}
	return open, nil
}

// settlePlacedFiles settles the clashes about files someone just put in a
// system on this branch's map: saying where a file belongs is the choice,
// whichever side it agrees with. The edit is recorded already, so a failure
// only leaves the question open.
func (s *Server) settlePlacedFiles(sqlDB *sql.DB, workspaceID, branch string, edits []db.MeaningEdit) {
	keys := []string{}
	for _, edit := range edits {
		if edit.Op == db.MeaningCreate || (edit.Op == db.MeaningAssign && edit.SystemID != "") {
			for _, id := range edit.FileIDs {
				if file, err := db.GetFileByID(sqlDB, id); err == nil && file != nil {
					keys = append(keys, db.MapFileKey(file.RelPath))
				}
			}
		}
	}
	if len(keys) == 0 {
		return
	}
	conflicts, err := db.GetBranchMapConflicts(sqlDB, workspaceID, branch)
	if err != nil || !slices.ContainsFunc(conflicts, func(c db.BranchMapConflict) bool { return slices.Contains(keys, c.Key) }) {
		return
	}
	if err := db.DeleteBranchMapConflicts(sqlDB, workspaceID, branch, keys); err != nil {
		log.Printf("[archd] settle map clashes on %s: %v", branch, err)
		return
	}
	s.broadcastBranchMaps(workspaceID, branch)
}

// groupConflicts gathers clashes by what they are about, with plain words for
// each side: one choice per system or file.
func groupConflicts(conflicts []db.BranchMapConflict, maps map[string]db.BranchMap) []branchMapConflictGroup {
	groups := []branchMapConflictGroup{}
	type subjectKey struct{ into, from, kind, id string }
	index := map[subjectKey]int{}
	models := map[string]db.MapModel{}
	model := func(branch string) db.MapModel {
		if m, ok := models[branch]; ok {
			return m
		}
		m := db.ResolveBranchMap(maps, branch)
		models[branch] = m
		return m
	}
	for _, conflict := range conflicts {
		subject, id := "file", ""
		if systemID, _, ok := db.MapKeySystem(conflict.Key); ok {
			subject, id = "system", systemID
		} else if relPath, ok := db.MapKeyFile(conflict.Key); ok {
			id = relPath
		}
		groupKey := subjectKey{conflict.Into, conflict.From, subject, id}
		at, ok := index[groupKey]
		if !ok {
			label := id
			if subject == "system" {
				label = model(conflict.Into).Name(id)
				if label == "" {
					label = model(conflict.From).Name(id)
				}
			}
			groups = append(groups, branchMapConflictGroup{
				Into: conflict.Into, From: conflict.From, Subject: subject, ID: id, Label: label, Keys: []string{},
			})
			at = len(groups) - 1
			index[groupKey] = at
		}
		// Rebuild both sides from the current maps. A stale browser can
		// refresh and review the new choice without losing the conflict.
		conflict.Ours = model(conflict.Into)[conflict.Key]
		conflict.Theirs = model(conflict.From)[conflict.Key]
		if entry, ok := maps[conflict.From].Layer[conflict.Key]; ok {
			conflict.Theirs = entry.To
		}
		groups[at].Keys = append(groups[at].Keys, conflict.Key)
		groups[at].values = append(groups[at].values, conflict)
	}
	for i := range groups {
		g := &groups[i]
		g.Ours, g.Theirs = describeConflictSides(g.values, model(g.Into), model(g.From))
		if g.Subject == "file" {
			g.OursID, g.TheirsID = db.MapFileSystem(g.values[0].Ours), db.MapFileSystem(g.values[0].Theirs)
		}
		// Include raw values too. Two different descriptions can have
		// exactly the same human-readable summary.
		review := []any{g, g.values}
		if g.Subject == "system" {
			review = append(review, model(g.Into).SystemValues(g.ID), model(g.From).SystemValues(g.ID))
		}
		raw, _ := json.Marshal(review)
		g.Revision = fmt.Sprintf("%x", sha256.Sum256(raw))
	}
	return groups
}

func describeConflictSides(conflicts []db.BranchMapConflict, ours, theirs db.MapModel) (string, string) {
	side := func(pick func(db.BranchMapConflict) string, names db.MapModel) string {
		parts := []string{}
		removed := false
		for _, conflict := range conflicts {
			_, field, isSystem := db.MapKeySystem(conflict.Key)
			value := pick(conflict)
			switch {
			case !isSystem:
				target := db.MapFileSystem(value)
				if target == "" {
					parts = append(parts, "in no system")
				} else {
					parts = append(parts, "in "+systemLabel(target, names, ours, theirs))
				}
			case field == "exists" && value == "":
				removed = true
			case field == "exists":
			case field == "name" && value != "":
				parts = append(parts, "named "+value)
			case field == "parent":
				if value == "" {
					parts = append(parts, "at the top level")
				} else {
					parts = append(parts, "inside "+systemLabel(value, names, ours, theirs))
				}
			case field == "description":
				parts = append(parts, "described differently")
			}
		}
		if removed {
			return "removed"
		}
		if len(parts) == 0 {
			return "unchanged"
		}
		return strings.Join(parts, ", ")
	}
	return side(func(c db.BranchMapConflict) string { return c.Ours }, ours),
		side(func(c db.BranchMapConflict) string { return c.Theirs }, theirs)
}

func systemLabel(id string, models ...db.MapModel) string {
	for _, model := range models {
		if name := model.Name(id); name != "" {
			return name
		}
	}
	return "a system that no longer exists"
}

func (s *Server) handleBranchMapMerge(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Revision    string `json:"revision"`
		WorkspaceID string `json:"workspaceId"`
		Branch      string `json:"branch"`
		Into        string `json:"into"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	sqlDB, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	var result branchMergeResult
	if strings.Contains(body.Branch, " / ") {
		unlock := s.branchLock(body.WorkspaceID)
		defer unlock()
		result, err = s.decideNestedLocked(sqlDB, body.WorkspaceID, body.Branch, body.Revision, "merge", nil)
	} else {
		result, err = s.mergeBranchMap(sqlDB, body.WorkspaceID, body.Branch, body.Into)
	}
	if err != nil {
		jsonError(w, err.Error(), http.StatusConflict)
		return
	}
	jsonOK(w, result)
}

// mapChoice settles one clash: which side's version the branch keeps.
type mapChoice struct {
	Keys     []string `json:"keys"`
	Choice   string   `json:"choice"`
	Revision string   `json:"revision"`
}

// handleBranchMapResolve settles any number of one branch's clashes together,
// so taking a whole side is one edit with one undo.
func (s *Server) handleBranchMapResolve(w http.ResponseWriter, r *http.Request) {
	var body struct {
		WorkspaceID string           `json:"workspaceId"`
		Into        string           `json:"into"`
		Actor       *db.MeaningActor `json:"actor"`
		Choices     []mapChoice      `json:"choices"`
		mapChoice                    // one clash, spelled without choices
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	choices := body.Choices
	if len(choices) == 0 {
		choices = []mapChoice{body.mapChoice}
	}
	for _, choice := range choices {
		if choice.Choice != "ours" && choice.Choice != "theirs" {
			jsonError(w, `choice must be "ours" or "theirs"`, http.StatusBadRequest)
			return
		}
	}
	sqlDB, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	unlock := s.branchLock(body.WorkspaceID)
	defer unlock()
	if strings.Contains(body.Into, " / ") {
		result := branchMergeResult{Into: body.Into}
		for _, choice := range choices {
			one, err := s.decideNestedLocked(sqlDB, body.WorkspaceID, body.Into, choice.Revision, choice.Choice, choice.Keys)
			if err != nil {
				jsonError(w, err.Error(), http.StatusConflict)
				return
			}
			result.From, result.Applied = one.From, result.Applied+one.Applied
		}
		jsonOK(w, result)
		return
	}
	if _, err := s.captureLiveBranchLocked(sqlDB, body.WorkspaceID); err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	maps, err := db.GetBranchMaps(sqlDB, body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	conflicts, err := db.GetBranchMapConflicts(sqlDB, body.WorkspaceID, body.Into)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	groups := groupConflicts(conflicts, maps)
	write := db.MapMergeWrite{Into: body.Into, Maps: maps, Actor: body.Actor}
	layer := db.MapLayer{}
	for _, choice := range choices {
		at := slices.IndexFunc(groups, func(group branchMapConflictGroup) bool {
			return group.Into == body.Into && group.Revision == choice.Revision && slices.Equal(group.Keys, choice.Keys)
		})
		if at < 0 {
			jsonError(w, "This map choice has changed. Review the latest changes and choose again.", http.StatusConflict)
			return
		}
		write.From = groups[at].From
		write.Resolved = append(write.Resolved, groups[at].Keys...)
		if choice.Choice == "theirs" {
			for _, c := range groups[at].values {
				layer[c.Key] = db.LayerEntry{From: c.Ours, To: c.Theirs}
			}
		}
	}
	write.Plan = db.PlanMapMerge(layer, db.ResolveBranchMap(maps, body.Into))
	applied, eventIDs, err := s.commitMapChanges(sqlDB, body.WorkspaceID, write, nil)
	if err != nil {
		jsonError(w, err.Error(), http.StatusConflict)
		return
	}
	jsonOK(w, branchMergeResult{Into: body.Into, From: write.From, Applied: applied, EventIDs: eventIDs})
}

func (s *Server) handleBranchMapDismiss(w http.ResponseWriter, r *http.Request) {
	var body struct {
		Revision    string `json:"revision"`
		WorkspaceID string `json:"workspaceId"`
		Branch      string `json:"branch"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	sqlDB, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	unlock := s.branchLock(body.WorkspaceID)
	defer unlock()
	if strings.Contains(body.Branch, " / ") {
		if _, err := s.decideNestedLocked(sqlDB, body.WorkspaceID, body.Branch, body.Revision, "dismiss", nil); err != nil {
			jsonError(w, err.Error(), http.StatusConflict)
			return
		}
		jsonOK(w, map[string]any{"branch": body.Branch, "dismissed": true})
		return
	}
	maps, err := db.GetBranchMaps(sqlDB, body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	row, ok := maps[body.Branch]
	if !ok {
		jsonError(w, "that branch has no map", http.StatusNotFound)
		return
	}
	row.Dismissed = true
	if err := db.SaveBranchMap(sqlDB, row); err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.broadcastBranchMaps(body.WorkspaceID, body.Branch)
	jsonOK(w, map[string]any{"branch": body.Branch, "dismissed": true})
}

// registerBranchMap starts a branch's map over the Floor's branch, where it
// was cut from here (a run's worktree, Create branch). A map that exists and
// has no changes yet takes that parent, since a guess made before Git had
// the branch could only pick by commits.
func (s *Server) registerBranchMap(sqlDB *sql.DB, workspaceID, branch string, floor db.Root) {
	unlock := s.branchLock(workspaceID)
	defer unlock()
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if err != nil || state == nil {
		return
	}
	maps, err := db.GetBranchMaps(sqlDB, workspaceID)
	if err != nil {
		return
	}
	parent := branchKey(floor)
	if _, ok := maps[parent]; !ok || parent == branch {
		parent = state.RootBranch
	}
	row, known := maps[branch]
	if checkout, err := gitworktree.Locate(floor.Path); err == nil {
		origin := checkout.ReadBranchOrigin(branch)
		if known && replacedBranch(row, origin) {
			if err := db.ArchiveBranchMap(sqlDB, workspaceID, branch); err != nil {
				log.Printf("[archd] preserve previous map for %s: %v", branch, err)
				return
			}
			row, known = db.BranchMap{}, false
		}
		row.Origin = origin.ID
	}
	if known && (len(row.Layer) > 0 || row.Parent == parent) {
		return
	}
	row.WorkspaceID, row.Branch, row.Parent, row.ForkCommit = workspaceID, branch, parent, floor.HeadCommit
	if err := db.SaveBranchMap(sqlDB, row); err != nil {
		log.Printf("[archd] start %s's map: %v", branch, err)
	}
}

// dismissBranchMap sets a branch's map aside without bringing it in.
func (s *Server) dismissBranchMap(sqlDB *sql.DB, workspaceID, branch string) {
	unlock := s.branchLock(workspaceID)
	defer unlock()
	maps, err := db.GetBranchMaps(sqlDB, workspaceID)
	if err != nil {
		return
	}
	if row, ok := maps[branch]; ok {
		row.Dismissed = true
		_ = db.SaveBranchMap(sqlDB, row)
	}
}
