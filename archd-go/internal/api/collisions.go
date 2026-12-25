package api

import (
	"database/sql"
	"net/http"
	"path/filepath"
	"sync"
	"time"

	"ambio.local/archd/internal/collision"
	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/delta"
	"ambio.local/archd/internal/gitworktree"
)

type collisionCacheEntry struct {
	snapshot  collision.Snapshot
	working   map[string]workingChanges
	expiresAt int64
}

// GET /api/collisions?workspace=...
//
// Git determines which files still diverge pairwise from a merge base. Ambio
// determines which semantic systems those files occupy and supplies the
// branch-stamped claims. No line-level conflict prediction happens here.
func (s *Server) handleCollisions(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.NotFound(w, r)
		return
	}
	workspaceID := r.URL.Query().Get("workspace")
	if workspaceID == "" {
		jsonError(w, "workspace is required", http.StatusBadRequest)
		return
	}
	sqlDB, err := s.dbFor(workspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	snapshot, err := s.cachedCrossBranchCollisions(sqlDB, workspaceID, time.Now().UnixMilli())
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	jsonOK(w, snapshot)
}

func (s *Server) cachedCrossBranchCollisions(
	sqlDB *sql.DB,
	workspaceID string,
	now int64,
) (collision.Snapshot, error) {
	entry, err := s.collisionsOf(sqlDB, workspaceID, now)
	return entry.snapshot, err
}

// collisionsOf is the collision snapshot with the uncommitted paths it was
// built from, so a checkouts snapshot does not read every checkout again.
// One caller builds at a time; the others wait and share it.
func (s *Server) collisionsOf(sqlDB *sql.DB, workspaceID string, now int64) (collisionCacheEntry, error) {
	defer s.buildLock("collisions", workspaceID)()
	s.mu.RLock()
	cached, ok := s.collisionCache[workspaceID]
	generation := s.checkoutGeneration[workspaceID]
	s.mu.RUnlock()
	if ok && cached.expiresAt > now {
		return cached, nil
	}
	roots, err := db.GetActiveRoots(sqlDB, workspaceID)
	if err != nil {
		return collisionCacheEntry{}, err
	}
	working := readWorkingChanges(roots)
	snapshot, err := s.crossBranchCollisions(sqlDB, workspaceID, now, roots, working)
	if err != nil {
		return collisionCacheEntry{}, err
	}
	entry := collisionCacheEntry{
		snapshot: snapshot, working: working, expiresAt: time.Now().Add(s.collisionCacheTTL).UnixMilli(),
	}
	s.mu.Lock()
	if s.checkoutGeneration[workspaceID] == generation {
		s.collisionCache[workspaceID] = entry
	}
	s.mu.Unlock()
	return entry, nil
}

// buildLock lets one caller at a time build a project's snapshot of a kind.
func (s *Server) buildLock(kind, workspaceID string) func() {
	lock, _ := s.buildLocks.LoadOrStore(kind+"\x00"+workspaceID, &sync.Mutex{})
	lock.(*sync.Mutex).Lock()
	return lock.(*sync.Mutex).Unlock
}

// workingChanges is what one checkout has not committed.
type workingChanges struct {
	paths []string
	err   error
}

func readWorkingChanges(roots []db.Root) map[string]workingChanges {
	read := make([]workingChanges, len(roots))
	eachCheckout(len(roots), func(index int) {
		read[index].paths, read[index].err = gitworktree.WorkingChangedPaths(roots[index].Path)
	})
	working := make(map[string]workingChanges, len(roots))
	for index, root := range roots {
		working[root.ID] = read[index]
	}
	return working
}

// checkoutReaders is how many checkouts are read at once: enough that the
// wait is not the sum of them, few enough to leave the computer alone.
const checkoutReaders = 4

func eachCheckout(count int, read func(index int)) {
	var wait sync.WaitGroup
	slots := make(chan struct{}, checkoutReaders)
	for index := range count {
		slots <- struct{}{}
		wait.Add(1)
		go func() {
			defer func() { <-slots; wait.Done() }()
			read(index)
		}()
	}
	wait.Wait()
}

func (s *Server) invalidateCollisionCache(workspaceID string) {
	s.mu.Lock()
	// A snapshot being built now may already have read the old state.
	s.checkoutGeneration[workspaceID]++
	delete(s.collisionCache, workspaceID)
	delete(s.checkoutsCache, workspaceID)
	s.mu.Unlock()
}

func (s *Server) crossBranchCollisions(
	sqlDB *sql.DB,
	workspaceID string,
	now int64,
	roots []db.Root,
	working map[string]workingChanges,
) (collision.Snapshot, error) {
	systems, err := db.GetSystems(sqlDB, workspaceID)
	if err != nil {
		return collision.Snapshot{}, err
	}
	systemNames := make(map[string]string, len(systems))
	for _, system := range systems {
		systemNames[system.ID] = system.Name
	}

	filesByRoot := make(map[string][]db.File, len(roots))
	globalBoundaries := map[string]collision.Boundary{}
	for _, root := range roots {
		files, filesErr := db.GetFilesByRoot(sqlDB, root.ID)
		if filesErr != nil {
			return collision.Snapshot{}, filesErr
		}
		filesByRoot[root.ID] = files
		for _, file := range files {
			if file.SystemID == nil || *file.SystemID == "" {
				continue
			}
			relPath := filepath.ToSlash(filepath.Clean(file.RelPath))
			if _, exists := globalBoundaries[relPath]; !exists {
				globalBoundaries[relPath] = collision.Boundary{
					SystemID: *file.SystemID, SystemName: systemNames[*file.SystemID],
				}
			}
		}
	}

	inputs := make([]collision.BranchInput, 0, len(roots))
	for _, root := range roots {
		pathSystems := make(map[string]collision.Boundary, len(globalBoundaries))
		for path, boundary := range globalBoundaries {
			pathSystems[path] = boundary
		}
		for _, file := range filesByRoot[root.ID] {
			if file.SystemID == nil || *file.SystemID == "" {
				continue
			}
			pathSystems[filepath.ToSlash(filepath.Clean(file.RelPath))] = collision.Boundary{
				SystemID: *file.SystemID, SystemName: systemNames[*file.SystemID],
			}
		}
		events, eventsErr := db.GetStructuralEventsForRoot(
			sqlDB, workspaceID, root.ID, root.Branch, 0,
		)
		if eventsErr != nil {
			return collision.Snapshot{}, eventsErr
		}
		summary := delta.Aggregate(events, 0, now)
		claims := delta.BuildClaims(
			summary, s.systemTopologyForRoot(sqlDB, workspaceID, root.ID),
		)
		claims = delta.ClassifyRealization(claims, dispatchedIntents(sqlDB, workspaceID))
		activeWork := []collision.Agent{}
		if sessions, sessionsErr := db.GetActiveWorkSessionsForRoot(
			sqlDB, workspaceID, root.ID, root.Branch,
		); sessionsErr != nil {
			return collision.Snapshot{}, sessionsErr
		} else {
			for _, session := range sessions {
				activeWork = append(activeWork, collision.Agent{
					SessionID: session.ID, Agent: session.Agent,
					Goal: session.Goal, StartedAt: session.StartedAt,
				})
			}
		}
		inputs = append(inputs, collision.BranchInput{
			RootID: root.ID, Branch: root.Branch, HeadCommit: root.HeadCommit,
			IsPrimary: root.IsPrimary, PathSystems: pathSystems, Claims: claims,
			ActiveWork: activeWork,
		})
	}

	pairs := make([]collision.PairInput, 0, len(roots)*(len(roots)-1)/2)
	for leftIndex := 0; leftIndex < len(roots); leftIndex++ {
		for rightIndex := leftIndex + 1; rightIndex < len(roots); rightIndex++ {
			left, right := roots[leftIndex], roots[rightIndex]
			pair := collision.PairInput{LeftRootID: left.ID, RightRootID: right.ID}
			switch {
			case headStateOf(left) == headUnborn || headStateOf(right) == headUnborn:
				pair.Error = "no commits yet: branches are compared after the first commit"
			case working[left.ID].err != nil:
				pair.Error = working[left.ID].err.Error()
			case working[right.ID].err != nil:
				pair.Error = working[right.ID].err.Error()
			default:
				base, baseErr := gitworktree.MergeBase(left.Path, left.HeadCommit, right.HeadCommit)
				if baseErr != nil {
					pair.Error = baseErr.Error()
					break
				}
				leftCommitted, leftErr := gitworktree.CommittedChangedPaths(
					left.Path, base, left.HeadCommit,
				)
				if leftErr != nil {
					pair.Error = leftErr.Error()
					break
				}
				rightCommitted, rightErr := gitworktree.CommittedChangedPaths(
					right.Path, base, right.HeadCommit,
				)
				if rightErr != nil {
					pair.Error = rightErr.Error()
					break
				}
				pair.LeftPaths = unionPaths(leftCommitted, working[left.ID].paths)
				pair.RightPaths = unionPaths(rightCommitted, working[right.ID].paths)
			}
			pairs = append(pairs, pair)
		}
	}
	return collision.Build(workspaceID, now, inputs, pairs), nil
}

func unionPaths(groups ...[]string) []string {
	seen := map[string]struct{}{}
	for _, paths := range groups {
		for _, path := range paths {
			seen[filepath.ToSlash(filepath.Clean(path))] = struct{}{}
		}
	}
	result := make([]string, 0, len(seen))
	for path := range seen {
		result = append(result, path)
	}
	return result
}
