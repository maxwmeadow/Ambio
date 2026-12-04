package api

import (
	"context"
	"database/sql"
	"errors"
	"fmt"
	"log"
	"net/http"
	"path/filepath"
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
//	POST /api/branch-maps/resolve  {workspaceId, into, keys[], choice: ours|theirs}
//	POST /api/branch-maps/dismiss  {workspaceId, branch}

type branchMapRuntime struct {
	mu          sync.Mutex
	locks       map[string]*sync.Mutex
	timers      map[string]*time.Timer
	lastDetect  map[string]time.Time
	lastCapture map[string]time.Time
	// shadows keeps another branch's map open between an agent's reads.
	shadows map[string]*keptShadow
}

func newBranchMapRuntime() *branchMapRuntime {
	return &branchMapRuntime{
		locks: map[string]*sync.Mutex{}, timers: map[string]*time.Timer{},
		lastDetect: map[string]time.Time{}, lastCapture: map[string]time.Time{},
		shadows: map[string]*keptShadow{},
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
// HEAD the checkout itself. A folder without Git has none.
func branchKey(root db.Root) string {
	if root.Branch != "" {
		return root.Branch
	}
	if root.HeadCommit != "" {
		return "@" + root.ID
	}
	return ""
}

func branchTip(repo, key string, roots []db.Root) string {
	if strings.HasPrefix(key, "@") {
		for _, root := range roots {
			if "@"+root.ID == key {
				return root.HeadCommit
			}
		}
		return ""
	}
	tip, err := gitworktree.ResolveCommit(repo, "refs/heads/"+key)
	if err != nil {
		return ""
	}
	return tip
}

func (s *Server) broadcastBranchMaps(workspaceID, branch string) {
	s.hub.Broadcast("branchmaps:changed", map[string]any{"workspaceId": workspaceID, "branch": branch})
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
		// A branch that goes on after its map was merged (or was made again
		// under the same name) has work of its own again: it can merge again.
		if row.MergedInto != "" && !strings.HasPrefix(other, "@") {
			tip, intoTip := branchTip(floor.Path, other, roots), branchTip(floor.Path, row.MergedInto, roots)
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
	// A branch renamed in Git (git branch -m) keeps its map: the old name is
	// gone and the new one has nothing of its own yet.
	if old, ok := maps[state.LiveBranch]; ok && !strings.HasPrefix(state.LiveBranch, "@") &&
		branchTip(floor.Path, state.LiveBranch, roots) == "" {
		if row, known := maps[key]; !known || (len(row.Layer) == 0 && row.Parent == old.Parent) || row.Parent == state.LiveBranch {
			if known {
				if _, err := sqlDB.Exec(`DELETE FROM branch_maps WHERE workspace_id=? AND branch=?`, workspaceID, key); err != nil {
					return false, err
				}
			}
			if err := db.RenameBranchMap(sqlDB, workspaceID, state.LiveBranch, key); err != nil {
				return false, err
			}
			log.Printf("[archd] %s's map follows the branch to %s", state.LiveBranch, key)
			s.broadcastBranchMaps(workspaceID, key)
			return false, nil
		}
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
		if name == key || name == rootBranch || candidate.MergedInto != "" || candidate.Dismissed ||
			descendsFrom(maps, name, key) {
			continue
		}
		candidates = append(candidates, name)
	}
	sort.Strings(candidates)
	for _, name := range candidates {
		candidateTip := branchTip(floor.Path, name, roots)
		if candidateTip == "" || candidateTip == tip {
			continue
		}
		base, err := gitworktree.MergeBase(floor.Path, tip, candidateTip)
		if err != nil {
			continue
		}
		distance := gitworktree.CountCommits(floor.Path, base, tip)
		// On a tie, the branch on the Floor: where a new branch is usually cut.
		closer := distance < bestDistance || (distance == bestDistance && name == state.LiveBranch && best != state.LiveBranch)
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

// branchTargetFor finds the branch an agent's working folder is on, when it
// is not the branch on the Floor. nil means the live map.
func (s *Server) branchTargetFor(sqlDB *sql.DB, workspaceID, cwd string) *branchTarget {
	if strings.TrimSpace(cwd) == "" {
		return nil
	}
	root, found, err := resolveWorkspaceRootForCwd(sqlDB, workspaceID, cwd)
	if err != nil || !found {
		return nil
	}
	floor, _, err := s.focusedRoot(sqlDB, workspaceID)
	if err != nil || root.ID == floor.ID {
		return nil
	}
	key := branchKey(root)
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if key == "" || err != nil || state == nil || key == state.LiveBranch {
		return nil
	}
	return &branchTarget{key: key, root: root, floor: floor}
}

// shadowFor opens a shadow map holding the target branch's map and its files.
func (s *Server) shadowFor(ctx context.Context, sqlDB *sql.DB, workspaceID string, target *branchTarget) (*db.ShadowMap, map[string]db.BranchMap, error) {
	// The branch may be built on the live map: read that as it is this moment.
	if _, err := s.captureLiveBranchLocked(sqlDB, workspaceID); err != nil {
		return nil, nil, err
	}
	maps, err := db.GetBranchMaps(sqlDB, workspaceID)
	if err != nil {
		return nil, nil, err
	}
	if _, ok := maps[target.key]; !ok {
		return nil, nil, fmt.Errorf("branch %s has no map yet", target.key)
	}
	files := db.ShadowFiles{Root: target.root.Path}
	if snapshot, err := s.checkouts(sqlDB, workspaceID, time.Now().UnixMilli()); err == nil {
		for _, checkout := range snapshot.Checkouts {
			if checkout.RootID != target.root.ID {
				continue
			}
			for _, file := range checkout.Overlay {
				switch file.Change {
				case overlayAdded:
					files.Added = append(files.Added, file.Path)
				case overlayDeleted:
					files.Deleted = append(files.Deleted, file.Path)
				}
			}
		}
	}
	shadow, err := db.OpenShadowMap(ctx, sqlDB, workspaceID, target.floor.ID, db.ResolveBranchMap(maps, target.key), files)
	return shadow, maps, err
}

// applyBranchMeaning applies an agent's edits to its own branch's map.
func (s *Server) applyBranchMeaning(
	sqlDB *sql.DB, workspaceID string, target *branchTarget, actor db.MeaningActor, edits []db.MeaningEdit,
) (db.MeaningResult, error) {
	return s.onBranchMap(sqlDB, workspaceID, target, func(on *db.MeaningTarget) (db.MeaningResult, error) {
		return db.ApplyMeaningEditsOn(sqlDB, on, workspaceID, actor, edits)
	})
}

// onBranchMap runs a meaning change on another branch's map and keeps what
// it changed as that branch's layer.
func (s *Server) onBranchMap(
	sqlDB *sql.DB, workspaceID string, target *branchTarget, change func(*db.MeaningTarget) (db.MeaningResult, error),
) (db.MeaningResult, error) {
	unlock := s.branchLock(workspaceID)
	defer unlock()
	ctx := context.Background()
	shadow, maps, err := s.shadowFor(ctx, sqlDB, workspaceID, target)
	if err != nil {
		return db.MeaningResult{}, err
	}
	defer shadow.Close()
	result, err := change(&db.MeaningTarget{Shadow: shadow, RootID: target.root.ID, Branch: target.root.Branch})
	if err != nil {
		return result, err
	}
	if err := s.storeShadowLayer(sqlDB, workspaceID, target.key, shadow, maps); err != nil {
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

func (s *Server) storeShadowLayer(sqlDB *sql.DB, workspaceID, key string, shadow *db.ShadowMap, maps map[string]db.BranchMap) error {
	after, observed, err := shadow.Read()
	if err != nil {
		return err
	}
	row := maps[key]
	parent := db.MapModel{}
	if row.Parent != "" {
		parent = db.ResolveBranchMap(maps, row.Parent)
	}
	row.Layer = db.CaptureLayer(row.Layer, parent, after, observed, nil)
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
		// Read before building: a change made meanwhile opens a new one next time.
		changes := s.hub.Changes()
		unlock := s.branchLock(workspaceID)
		shadow, _, err := s.shadowFor(ctx, sqlDB, workspaceID, target)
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
	From      string   `json:"from"`
	Into      string   `json:"into"`
	Applied   int      `json:"applied"`
	Conflicts int      `json:"conflicts"`
	Failed    []string `json:"failed,omitempty"`
}

// mergeBranchMap brings a branch's map changes into another branch's map.
func (s *Server) mergeBranchMap(sqlDB *sql.DB, workspaceID, from, into string) (branchMergeResult, error) {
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
		into = fromRow.Parent
		result.Into = into
	}
	if _, ok := maps[into]; !ok || into == from {
		return result, fmt.Errorf("cannot merge %s's map into %q", from, into)
	}
	if descendsFrom(maps, into, from) {
		return result, fmt.Errorf("%s is built on %s's map", into, from)
	}
	before := db.ResolveBranchMap(maps, into)
	plan := db.PlanMapMerge(fromRow.Layer, before)
	applied, failed, err := s.applyMapChanges(sqlDB, workspaceID, into, maps, plan.Changes, before, plan.Applied)
	if err != nil {
		return result, err
	}
	result.Applied, result.Failed = applied, failed
	for i := range plan.Conflicts {
		plan.Conflicts[i].From = from
	}
	if err := db.SaveBranchMapConflicts(sqlDB, workspaceID, into, from, plan.Conflicts); err != nil {
		return result, err
	}
	result.Conflicts = len(plan.Conflicts)
	maps, err = db.GetBranchMaps(sqlDB, workspaceID)
	if err != nil {
		return result, err
	}
	fromRow = maps[from]
	fromRow.MergedInto, fromRow.MergedAt, fromRow.Parent = into, time.Now().UnixMilli(), into
	fromRow.Layer = db.PruneLayer(fromRow.Layer, db.ResolveBranchMap(maps, into))
	if err := db.SaveBranchMap(sqlDB, fromRow); err != nil {
		return result, err
	}
	log.Printf("[archd] merged %s's map into %s: %d applied, %d to resolve", from, into, applied, result.Conflicts)
	s.broadcastBranchMaps(workspaceID, into)
	return result, nil
}

// applyMapChanges makes changes to a branch's map as meaning edits: on the
// live tables when it is on the Floor, else on its shadow map. Each edit
// applies on its own, so one that no longer fits does not stop the rest.
func (s *Server) applyMapChanges(
	sqlDB *sql.DB, workspaceID, into string, maps map[string]db.BranchMap,
	changes db.MapLayer, before, after db.MapModel,
) (int, []string, error) {
	if len(changes) == 0 {
		return 0, nil, nil
	}
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if err != nil || state == nil {
		return 0, nil, err
	}
	floor, _, err := s.focusedRoot(sqlDB, workspaceID)
	if err != nil {
		return 0, nil, err
	}
	actor := db.MeaningActor{Kind: "human"}
	failed := []string{}
	applied := 0
	if into == state.LiveBranch {
		files, err := db.GetFilesByRoot(sqlDB, floor.ID)
		if err != nil {
			return 0, nil, err
		}
		edits, pending := db.MapChangesToEdits(changes, before, after, fileIDsByPath(files))
		for _, edit := range edits {
			result, err := db.ApplyMeaningEdits(sqlDB, workspaceID, actor, []db.MeaningEdit{edit})
			if err != nil {
				failed = append(failed, describeFailedEdit(edit, before, err))
				continue
			}
			applied++
			s.broadcastMeaning(workspaceID, result)
		}
		if len(pending) > 0 {
			if state.Pending == nil {
				state.Pending = map[string]string{}
			}
			for relPath, value := range pending {
				state.Pending[relPath] = value
			}
			if err := db.SaveBranchMapState(sqlDB, *state); err != nil {
				return applied, failed, err
			}
			applied += len(pending)
		}
		_, err = s.captureLiveBranchLocked(sqlDB, workspaceID)
		return applied, failed, err
	}
	ctx := context.Background()
	target := &branchTarget{key: into, floor: floor, root: floor}
	if root := checkoutOf(sqlDB, workspaceID, into); root != nil {
		target.root = *root
	}
	shadow, maps, err := s.shadowFor(ctx, sqlDB, workspaceID, target)
	if err != nil {
		return 0, nil, err
	}
	defer shadow.Close()
	rows, err := shadow.Conn.QueryContext(ctx, `SELECT id, rel_path FROM files WHERE root_id = ?`, floor.ID)
	if err != nil {
		return 0, nil, err
	}
	byPath := map[string]string{}
	for rows.Next() {
		var id, relPath string
		if rows.Scan(&id, &relPath) == nil {
			byPath[filepath.ToSlash(relPath)] = id
		}
	}
	rows.Close()
	edits, pending := db.MapChangesToEdits(changes, before, after, byPath)
	meaningTarget := &db.MeaningTarget{Shadow: shadow, RootID: target.root.ID, Branch: target.root.Branch}
	if target.root.Branch == "" {
		meaningTarget.Branch = into
	}
	for _, edit := range edits {
		if _, err := db.ApplyMeaningEditsOn(sqlDB, meaningTarget, workspaceID, actor, []db.MeaningEdit{edit}); err != nil {
			failed = append(failed, describeFailedEdit(edit, before, err))
			continue
		}
		applied++
	}
	if err := s.storeShadowLayer(sqlDB, workspaceID, into, shadow, maps); err != nil {
		return applied, failed, err
	}
	if len(pending) > 0 {
		maps, err = db.GetBranchMaps(sqlDB, workspaceID)
		if err != nil {
			return applied, failed, err
		}
		row := maps[into]
		if row.Layer == nil {
			row.Layer = db.MapLayer{}
		}
		for relPath, value := range pending {
			key := "f/" + relPath
			from := ""
			if entry, ok := row.Layer[key]; ok {
				from = entry.From
			}
			row.Layer[key] = db.LayerEntry{From: from, To: value}
		}
		if err := db.SaveBranchMap(sqlDB, row); err != nil {
			return applied, failed, err
		}
		applied += len(pending)
	}
	return applied, failed, nil
}

func checkoutOf(sqlDB *sql.DB, workspaceID, key string) *db.Root {
	roots, err := db.GetActiveRoots(sqlDB, workspaceID)
	if err != nil {
		return nil
	}
	for i := range roots {
		if branchKey(roots[i]) == key {
			return &roots[i]
		}
	}
	return nil
}

func fileIDsByPath(files []db.File) map[string]string {
	byPath := make(map[string]string, len(files))
	for _, file := range files {
		byPath[filepath.ToSlash(file.RelPath)] = file.ID
	}
	return byPath
}

func describeFailedEdit(edit db.MeaningEdit, model db.MapModel, err error) string {
	name := model.Name(edit.SystemID)
	if name == "" {
		name = edit.Name
	}
	reason := err.Error()
	if errors.Is(err, db.ErrMeaningEdit) {
		reason = strings.TrimPrefix(reason, db.ErrMeaningEdit.Error()+": ")
	}
	return fmt.Sprintf("%s %s: %s", edit.Op, name, reason)
}

// detectBranchMerges notices branches whose commits have reached the branch
// their map is built on (a merge in a terminal, by an agent, or a pull of a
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
	for _, name := range names {
		row := maps[name]
		if name == state.RootBranch || row.Parent == "" || row.MergedInto != "" || row.Dismissed ||
			len(row.Layer) == 0 || strings.HasPrefix(name, "@") {
			continue
		}
		tip := branchTip(floor.Path, name, roots)
		parentTip := branchTip(floor.Path, row.Parent, roots)
		if tip == "" || parentTip == "" || tip == row.ForkCommit {
			continue
		}
		if gitworktree.IsAncestor(floor.Path, tip, parentTip) {
			if _, err := s.mergeBranchMap(sqlDB, workspaceID, name, row.Parent); err != nil {
				log.Printf("[archd] merge %s's map into %s: %v", name, row.Parent, err)
			}
		}
	}
}

// ─── Endpoints ────────────────────────────────────────────────────────────────

type branchMapSummary struct {
	Branch     string `json:"branch"`
	Parent     string `json:"parent"`
	MergedInto string `json:"mergedInto,omitempty"`
	MergedAt   int64  `json:"mergedAt,omitempty"`
	Dismissed  bool   `json:"dismissed,omitempty"`
	// Gone marks a branch Git no longer has whose map changes were never
	// brought in: squash merged, rebased or deleted.
	Gone bool `json:"gone,omitempty"`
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
	Subject string   `json:"subject"`
	ID      string   `json:"id"`
	Label   string   `json:"label"`
	Keys    []string `json:"keys"`
	Ours    string   `json:"ours"`
	Theirs  string   `json:"theirs"`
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
	if err := s.captureLiveBranch(sqlDB, workspaceID); err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	state, err := db.GetBranchMapState(sqlDB, workspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if state == nil {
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
		if summary.RootIDs == nil {
			summary.RootIDs = []string{}
		}
		if name != state.RootBranch {
			touched, created, files, renamed := layerTouches(row.Layer, live)
			summary.Systems, summary.Created, summary.Files, summary.Renamed = touched, created, files, renamed
		}
		if name != state.RootBranch && row.MergedInto == "" && !row.Dismissed && len(row.Layer) > 0 &&
			!strings.HasPrefix(name, "@") && floor.Path != "" && len(byBranch[name]) == 0 &&
			branchTip(floor.Path, name, roots) == "" {
			summary.Gone = true
		}
		summaries = append(summaries, summary)
	}
	conflicts, err := db.GetBranchMapConflicts(sqlDB, workspaceID, "")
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

// groupConflicts gathers clashes by what they are about, with plain words for
// each side: one choice per system or file.
func groupConflicts(conflicts []db.BranchMapConflict, maps map[string]db.BranchMap) []branchMapConflictGroup {
	groups := []branchMapConflictGroup{}
	index := map[string]int{}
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
		groupKey := conflict.Into + "|" + subject + "|" + id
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
		groups[at].Keys = append(groups[at].Keys, conflict.Key)
	}
	byGroup := map[string][]db.BranchMapConflict{}
	for _, conflict := range conflicts {
		subject, id := "file", ""
		if systemID, _, ok := db.MapKeySystem(conflict.Key); ok {
			subject, id = "system", systemID
		} else if relPath, ok := db.MapKeyFile(conflict.Key); ok {
			id = relPath
		}
		groupKey := conflict.Into + "|" + subject + "|" + id
		byGroup[groupKey] = append(byGroup[groupKey], conflict)
	}
	for groupKey, at := range index {
		ours, theirs := describeConflictSides(byGroup[groupKey], model(groups[at].Into), model(groups[at].From))
		groups[at].Ours, groups[at].Theirs = ours, theirs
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
	result, err := s.mergeBranchMap(sqlDB, body.WorkspaceID, body.Branch, body.Into)
	if err != nil {
		jsonError(w, err.Error(), http.StatusConflict)
		return
	}
	jsonOK(w, result)
}

func (s *Server) handleBranchMapResolve(w http.ResponseWriter, r *http.Request) {
	var body struct {
		WorkspaceID string   `json:"workspaceId"`
		Into        string   `json:"into"`
		Keys        []string `json:"keys"`
		Choice      string   `json:"choice"`
	}
	if !decodeJSON(w, r, &body) {
		return
	}
	if body.Choice != "ours" && body.Choice != "theirs" {
		jsonError(w, `choice must be "ours" or "theirs"`, http.StatusBadRequest)
		return
	}
	sqlDB, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	unlock := s.branchLock(body.WorkspaceID)
	defer unlock()
	conflicts, err := db.GetBranchMapConflicts(sqlDB, body.WorkspaceID, body.Into)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	wanted := map[string]bool{}
	for _, key := range body.Keys {
		wanted[key] = true
	}
	chosen := []db.BranchMapConflict{}
	for _, conflict := range conflicts {
		if wanted[conflict.Key] {
			chosen = append(chosen, conflict)
		}
	}
	if len(chosen) == 0 {
		jsonError(w, "nothing to resolve: those clashes are already settled", http.StatusNotFound)
		return
	}
	result := branchMergeResult{Into: body.Into, From: chosen[0].From}
	if body.Choice == "theirs" {
		if _, err := s.captureLiveBranchLocked(sqlDB, body.WorkspaceID); err != nil {
			jsonError(w, err.Error(), http.StatusInternalServerError)
			return
		}
		maps, err := db.GetBranchMaps(sqlDB, body.WorkspaceID)
		if err != nil {
			jsonError(w, err.Error(), http.StatusInternalServerError)
			return
		}
		before := db.ResolveBranchMap(maps, body.Into)
		layer := db.MapLayer{}
		for _, conflict := range chosen {
			layer[conflict.Key] = db.LayerEntry{From: before[conflict.Key], To: conflict.Theirs}
		}
		plan := db.PlanMapMerge(layer, before)
		applied, failed, err := s.applyMapChanges(sqlDB, body.WorkspaceID, body.Into, maps, plan.Changes, before, plan.Applied)
		if err != nil {
			jsonError(w, err.Error(), http.StatusInternalServerError)
			return
		}
		result.Applied, result.Failed = applied, failed
	}
	keys := make([]string, 0, len(chosen))
	for _, conflict := range chosen {
		keys = append(keys, conflict.Key)
	}
	if err := db.DeleteBranchMapConflicts(sqlDB, body.WorkspaceID, body.Into, keys); err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.broadcastBranchMaps(body.WorkspaceID, body.Into)
	jsonOK(w, result)
}

func (s *Server) handleBranchMapDismiss(w http.ResponseWriter, r *http.Request) {
	var body struct {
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
