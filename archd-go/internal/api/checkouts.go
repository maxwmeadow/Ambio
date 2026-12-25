package api

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"log"
	"net/http"
	"path/filepath"
	"slices"
	"sort"
	"strings"
	"time"

	"ambio.local/archd/internal/collision"
	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
	"ambio.local/archd/internal/indexer"
)

// Checkout head states, as the branch chip words them.
const (
	headCommit   = "commit"
	headDetached = "detached"
	headUnborn   = "unborn"
	headNone     = "none" // a plain folder: no Git at all
)

// checkoutStatus is one working copy of the project as the branch chip and
// Checkouts popover show it (docs/GIT_AND_PROJECT_SHAPES.md "The experience").
type checkoutStatus struct {
	RootID     string `json:"rootId"`
	Path       string `json:"path"`
	Branch     string `json:"branch"`
	HeadCommit string `json:"headCommit"`
	HeadState  string `json:"headState"`
	IsPrimary  bool   `json:"isPrimary"`
	// IsAmbioRun marks a worktree Ambio made for an agent run, which it can
	// apply or discard (worktree_runs.go).
	IsAmbioRun bool `json:"isAmbioRun"`
	// IsFocused marks the checkout the Floor shows.
	IsFocused    bool   `json:"isFocused"`
	ChangedFiles int    `json:"changedFiles"`
	Upstream     string `json:"upstream,omitempty"`
	Ahead        int    `json:"ahead"`
	Behind       int    `json:"behind"`
	// FetchedAt is when the repository last heard from a remote (ms; 0 if
	// never), and PublishRemote where a branch without an upstream would be
	// published. Both are read for the Floor's checkout only.
	FetchedAt        int64                `json:"fetchedAt,omitempty"`
	RemoteUnverified bool                 `json:"remoteUnverified,omitempty"`
	PublishRemote    string               `json:"publishRemote,omitempty"`
	Remotes          []gitworktree.Remote `json:"remotes,omitempty"`
	RemoteRevision   string               `json:"remoteRevision,omitempty"`
	Agents           []collision.Agent    `json:"agents"`
	// TouchedSystems counts systems this checkout changes against the others;
	// CollidingSystems those another checkout changes too.
	TouchedSystems   int    `json:"touchedSystems"`
	CollidingSystems int    `json:"collidingSystems"`
	Error            string `json:"error,omitempty"`
	// Overlay is what this checkout changes against its merge base with the
	// Floor's checkout (overlays.go); empty for the Floor's own checkout.
	Overlay          []overlayFile `json:"overlay"`
	OverlayTruncated int           `json:"overlayTruncated,omitempty"`
}

type checkoutsCacheEntry struct {
	snapshot  checkoutsSnapshot
	expiresAt int64
}

type checkoutsSnapshot struct {
	WorkspaceID string `json:"workspaceId"`
	// VCS is "git"; "repos" for a folder that is not a checkout but holds
	// several repositories; "none" for a folder without Git at all.
	VCS        string                        `json:"vcs"`
	Checkouts  []checkoutStatus              `json:"checkouts"`
	Collisions []collision.BoundaryCollision `json:"collisions"`
	// Repositories nested in the Floor's folder: one of several under a
	// parent folder, or a submodule (docs/GIT_AND_PROJECT_SHAPES.md stage 6).
	Repositories     []repositoryStatus            `json:"repositories"`
	RepositoryIssues []repositoryIssue             `json:"repositoryIssues,omitempty"`
	Recovery         *gitworktree.InterruptedWrite `json:"recovery,omitempty"`
}

type repositoryStatus struct {
	// Folder is relative to the Floor's checkout.
	Folder           string               `json:"folder"`
	FrameID          string               `json:"frameId,omitempty"`
	Path             string               `json:"path,omitempty"`
	Branch           string               `json:"branch"`
	HeadCommit       string               `json:"headCommit"`
	HeadState        string               `json:"headState"`
	ChangedFiles     int                  `json:"changedFiles"`
	Upstream         string               `json:"upstream,omitempty"`
	Ahead            int                  `json:"ahead"`
	Behind           int                  `json:"behind"`
	FetchedAt        int64                `json:"fetchedAt,omitempty"`
	RemoteUnverified bool                 `json:"remoteUnverified,omitempty"`
	PublishRemote    string               `json:"publishRemote,omitempty"`
	Remotes          []gitworktree.Remote `json:"remotes,omitempty"`
	RemoteRevision   string               `json:"remoteRevision,omitempty"`
	Submodule        bool                 `json:"submodule,omitempty"`
	Error            string               `json:"error,omitempty"`
	Worktrees        []checkoutStatus     `json:"worktrees,omitempty"`
}

func repositoryState(folder string) repositoryStatus {
	status := repositoryStatus{HeadState: headCommit, Path: folder}
	checkout, err := gitworktree.Locate(folder)
	if err != nil || !sameRootPath(checkout.TopLevel, folder) {
		status.Error, status.HeadState = "Git could not locate this repository.", headNone
		return status
	}
	head, err := checkout.ReadHead()
	if err != nil {
		status.Error = err.Error()
		return status
	}
	status.Branch, status.HeadCommit = head.Branch, head.Commit
	switch {
	case head.Branch == gitworktree.DetachedBranch:
		status.HeadState = headDetached
	case head.Commit == "":
		status.HeadState = headUnborn
	}
	status.Submodule, err = gitworktree.IsSubmodule(folder)
	if err != nil {
		status.Error = err.Error()
		return status
	}
	if git, err := gitworktree.ReadStatus(folder); err == nil {
		status.RemoteUnverified = git.UpstreamGone
		status.ChangedFiles, status.Upstream, status.Ahead, status.Behind = git.ChangedFiles, git.Upstream, git.Ahead, git.Behind
	} else {
		status.Error = err.Error()
	}
	if fetched := gitworktree.FetchedAt(folder); !fetched.IsZero() {
		status.FetchedAt = fetched.UnixMilli()
	}
	if remotes, err := gitworktree.ListRemotes(folder); err == nil {
		status.Remotes = remotes
		status.RemoteRevision = remoteRevision(remotes)
		status.PublishRemote = gitworktree.PublishRemote(remoteNames(remotes))
	}
	return status
}

// A remote name can stay the same while its address changes.
func remoteRevision(remotes []gitworktree.Remote) string {
	data, _ := json.Marshal(remotes)
	return fmt.Sprintf("%x", sha256.Sum256(data))
}

func remoteNames(remotes []gitworktree.Remote) []string {
	names := make([]string, len(remotes))
	for i, remote := range remotes {
		names[i] = remote.Name
	}
	return names
}

// sourceControlCheckout resolves the selected repository within the watched
// Floor folder. The projected checkout borrows the Floor root's identity for
// indexing. Git commands use the selected repository's own path and HEAD.
func (s *Server) sourceControlCheckout(sqlDB *sql.DB, workspaceID, repository string, write bool) (db.Root, []db.Root, error) {
	root, roots, err := s.focusedRoot(sqlDB, workspaceID)
	if err == nil && write {
		err = verifyBindings(sqlDB, root)
	}
	// Git can finish a switch before the worktree monitor updates the
	// indexed root. Resolve the live branch just as for a nested checkout.
	if err == nil && write && repository == "" && headStateOf(root) != headNone {
		checkout, locateErr := gitworktree.Locate(root.Path)
		if locateErr != nil {
			return db.Root{}, nil, locateErr
		}
		head, readErr := checkout.ReadHead()
		if readErr != nil {
			return db.Root{}, nil, readErr
		}
		root.Branch, root.HeadCommit = head.Branch, head.Commit
	}
	if err != nil || repository == "" {
		return root, roots, err
	}
	if !slices.Contains(s.cachedNestedRepositories(root), repository) {
		return db.Root{}, nil, fmt.Errorf("that repository is not part of this project")
	}
	folder := filepath.Join(root.Path, filepath.FromSlash(repository))
	relative, err := filepath.Rel(resolvedRootPath(root.Path), resolvedRootPath(folder))
	if err != nil || relative == "." || relative == ".." || strings.HasPrefix(relative, ".."+string(filepath.Separator)) {
		return db.Root{}, nil, fmt.Errorf("that repository is outside this project")
	}
	checkout, err := gitworktree.Locate(folder)
	if err != nil || !sameRootPath(checkout.TopLevel, folder) {
		return db.Root{}, nil, fmt.Errorf("that repository is no longer available")
	}
	if write {
		submodule, err := gitworktree.IsSubmodule(folder)
		if err != nil {
			return db.Root{}, nil, err
		}
		if submodule {
			return db.Root{}, nil, fmt.Errorf("this submodule follows the commit pinned by its parent repository")
		}
	}
	head, err := checkout.ReadHead()
	if err != nil {
		return db.Root{}, nil, err
	}
	root.Path, root.Branch, root.HeadCommit = folder, head.Branch, head.Commit
	return root, nil, nil
}

func headStateOf(root db.Root) string {
	switch {
	case root.Branch == "" && strings.Trim(root.HeadCommit, "0") == "":
		return headNone
	case root.Branch == gitworktree.DetachedBranch:
		return headDetached
	case strings.Trim(root.HeadCommit, "0") == "":
		return headUnborn
	}
	return headCommit
}

// GET /api/checkouts?workspace=...
func (s *Server) handleCheckouts(w http.ResponseWriter, r *http.Request) {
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
	snapshot, err := s.checkouts(sqlDB, workspaceID, time.Now().UnixMilli())
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	jsonOK(w, snapshot)
}

// checkouts serves a snapshot at most collisionCacheTTL old, like collisions.
// The poll and the app ask at the same time; one builds and the rest share it.
func (s *Server) checkouts(sqlDB *sql.DB, workspaceID string, now int64) (checkoutsSnapshot, error) {
	return s.shareCheckouts(sqlDB, workspaceID, now, false)
}

func (s *Server) shareCheckouts(sqlDB *sql.DB, workspaceID string, now int64, fresh bool) (checkoutsSnapshot, error) {
	defer s.buildLock("checkouts", workspaceID)()
	s.mu.RLock()
	cached, ok := s.checkoutsCache[workspaceID]
	generation := s.checkoutGeneration[workspaceID]
	s.mu.RUnlock()
	if ok && !fresh && cached.expiresAt > now {
		return cached.snapshot, nil
	}
	snapshot, err := s.buildCheckouts(sqlDB, workspaceID, now)
	if err != nil {
		return checkoutsSnapshot{}, err
	}
	s.mu.Lock()
	if s.checkoutGeneration[workspaceID] == generation {
		s.checkoutsCache[workspaceID] = checkoutsCacheEntry{
			snapshot: snapshot, expiresAt: time.Now().Add(s.collisionCacheTTL).UnixMilli(),
		}
	}
	s.mu.Unlock()
	return snapshot, nil
}

func (s *Server) buildCheckouts(sqlDB *sql.DB, workspaceID string, now int64) (checkoutsSnapshot, error) {
	roots, err := db.GetActiveRoots(sqlDB, workspaceID)
	if err != nil {
		return checkoutsSnapshot{}, err
	}
	shared, err := s.collisionsOf(sqlDB, workspaceID, now)
	if err != nil {
		return checkoutsSnapshot{}, err
	}
	collisions := shared.snapshot
	branches := make(map[string]collision.Branch, len(collisions.Branches))
	for _, branch := range collisions.Branches {
		branches[branch.RootID] = branch
	}
	colliding := map[string]int{}
	for _, shared := range collisions.Collisions {
		for _, branch := range shared.Branches {
			colliding[branch.RootID]++
		}
	}

	snapshot := checkoutsSnapshot{
		WorkspaceID:  workspaceID,
		VCS:          "git",
		Checkouts:    make([]checkoutStatus, 0, len(roots)),
		Collisions:   collisions.Collisions,
		Repositories: []repositoryStatus{},
	}
	if snapshot.Collisions == nil {
		snapshot.Collisions = []collision.BoundaryCollision{}
	}
	s.mu.RLock()
	for _, root := range roots {
		_, watched := s.watchers[root.ID]
		branch := branches[root.ID]
		status := checkoutStatus{
			RootID:           root.ID,
			Path:             root.Path,
			Branch:           root.Branch,
			HeadCommit:       root.HeadCommit,
			HeadState:        headStateOf(root),
			IsPrimary:        root.IsPrimary,
			IsFocused:        watched,
			IsAmbioRun:       s.isAmbioWorktree(root),
			Agents:           branch.ActiveWork,
			TouchedSystems:   len(branch.TouchedSystems),
			CollidingSystems: colliding[root.ID],
		}
		if status.Agents == nil {
			status.Agents = []collision.Agent{}
		}
		status.Overlay = []overlayFile{}
		snapshot.Checkouts = append(snapshot.Checkouts, status)
	}
	s.mu.RUnlock()

	eachCheckout(len(snapshot.Checkouts), func(index int) {
		checkout := &snapshot.Checkouts[index]
		if checkout.HeadState == headNone {
			return
		}
		gitStatus, statusErr := gitworktree.ReadStatus(checkout.Path)
		if statusErr != nil {
			checkout.Error = statusErr.Error()
			return
		}
		checkout.ChangedFiles = gitStatus.ChangedFiles
		checkout.Upstream, checkout.Ahead, checkout.Behind = gitStatus.Upstream, gitStatus.Ahead, gitStatus.Behind
		_, checkout.RemoteUnverified = s.failedFetch.Load(checkout.Path)
		checkout.RemoteUnverified = checkout.RemoteUnverified || gitStatus.UpstreamGone
		if checkout.IsFocused {
			if fetched := gitworktree.FetchedAt(checkout.Path); !fetched.IsZero() {
				checkout.FetchedAt = fetched.UnixMilli()
			}
			if remotes, err := gitworktree.ListRemotes(checkout.Path); err == nil {
				checkout.Remotes = remotes
				checkout.RemoteRevision = remoteRevision(remotes)
				checkout.PublishRemote = gitworktree.PublishRemote(remoteNames(remotes))
			}
		}
	})
	var focused *db.Root
	for index := range roots {
		if snapshot.checkoutFocused(roots[index].ID) {
			focused = &roots[index]
		}
	}
	if focused != nil && len(roots) > 1 {
		floorFiles, filesErr := db.GetFilesByRoot(sqlDB, focused.ID)
		if filesErr != nil {
			return checkoutsSnapshot{}, filesErr
		}
		for index := range snapshot.Checkouts {
			checkout := &snapshot.Checkouts[index]
			if checkout.IsFocused {
				continue
			}
			for _, root := range roots {
				if root.ID != checkout.RootID {
					continue
				}
				overlay, truncated, overlayErr := checkoutOverlay(*focused, floorFiles, root, shared.working[root.ID].paths)
				if overlayErr != nil {
					if checkout.Error == "" {
						checkout.Error = overlayErr.Error()
					}
					continue
				}
				checkout.Overlay, checkout.OverlayTruncated = overlay, truncated
			}
		}
	}
	if focused != nil {
		if err := verifyBindings(sqlDB, *focused); err != nil && !errors.As(err, &snapshot.Recovery) {
			saved, err := db.RepositoryBindings(sqlDB, focused.ID)
			if err != nil {
				return checkoutsSnapshot{}, err
			}
			snapshot.RepositoryIssues = reviewBindings(*focused, saved, observeBindings(*focused, s.nestedRepositories(*focused)))
		}
		var floorFiles []db.File
		for _, folder := range s.cachedNestedRepositories(*focused) {
			repository := repositoryState(filepath.Join(focused.Path, filepath.FromSlash(folder)))
			if _, failed := s.failedFetch.Load(repository.Path); failed {
				repository.RemoteUnverified = true
			}
			repository.Folder = folder
			repository.FrameID = indexer.RepositoryFrameID(workspaceID, folder)
			if !repository.Submodule && repository.HeadState == headCommit {
				trees, err := gitworktree.Discover(repository.Path)
				if err == nil && len(trees) > 1 {
					if floorFiles == nil {
						floorFiles, err = db.GetFilesByRoot(sqlDB, focused.ID)
						if err != nil {
							return checkoutsSnapshot{}, err
						}
					}
					repository.Worktrees = nestedWorktrees(*focused, repository, trees, floorFiles)
				}
			}
			snapshot.Repositories = append(snapshot.Repositories, repository)
		}
	}
	if len(snapshot.Checkouts) == 1 && snapshot.Checkouts[0].HeadState == headNone {
		snapshot.VCS = "none"
		if len(snapshot.Repositories) > 0 {
			snapshot.VCS = "repos"
		}
	}

	// The Floor's checkout first, then Git's primary, then by branch.
	sort.SliceStable(snapshot.Checkouts, func(left, right int) bool {
		a, b := snapshot.Checkouts[left], snapshot.Checkouts[right]
		if a.IsFocused != b.IsFocused {
			return a.IsFocused
		}
		if a.IsPrimary != b.IsPrimary {
			return a.IsPrimary
		}
		return a.Branch < b.Branch
	})
	return snapshot, nil
}

func nestedWorktrees(floor db.Root, repository repositoryStatus, trees []gitworktree.Worktree, files []db.File) []checkoutStatus {
	focused := floor
	focused.Path, focused.Branch, focused.HeadCommit = repository.Path, repository.Branch, repository.HeadCommit
	repositoryFiles := filesInRepository(files, repository.Folder)
	var worktrees []checkoutStatus
	for _, tree := range trees {
		if sameRootPath(tree.Path, focused.Path) {
			continue
		}
		root := focused
		root.ID = stableRootID(floor.WorkspaceID, tree.Path)
		root.Path, root.Branch, root.HeadCommit = tree.Path, tree.Branch, tree.HeadCommit
		root.IgnoredPaths = ignoredPathsForWorktree(floor.IgnoredPaths, focused.Path, root.Path)
		status := checkoutStatus{
			RootID: root.ID, Path: root.Path, Branch: root.Branch, HeadCommit: root.HeadCommit,
			HeadState: headStateOf(root), IsPrimary: tree.Primary,
			Agents: []collision.Agent{}, Overlay: []overlayFile{},
		}
		if git, err := gitworktree.ReadStatus(root.Path); err == nil {
			status.ChangedFiles, status.Upstream, status.Ahead, status.Behind = git.ChangedFiles, git.Upstream, git.Ahead, git.Behind
		} else {
			status.Error = err.Error()
		}
		if overlay, truncated, err := checkoutOverlay(focused, repositoryFiles, root, nil); err == nil {
			touched := map[string]bool{}
			for i := range overlay {
				overlay[i].Path = repository.Folder + "/" + overlay[i].Path
				if overlay[i].SystemID != "" {
					touched[overlay[i].SystemID] = true
				}
			}
			status.Overlay, status.OverlayTruncated, status.TouchedSystems = overlay, truncated, len(touched)
		} else if status.Error == "" {
			status.Error = err.Error()
		}
		worktrees = append(worktrees, status)
	}
	return worktrees
}

func (snapshot checkoutsSnapshot) checkoutFocused(rootID string) bool {
	for _, checkout := range snapshot.Checkouts {
		if checkout.RootID == rootID {
			return checkout.IsFocused
		}
	}
	return false
}

// POST /api/checkouts/focus {workspaceId, rootId}
//
// Shows another checkout on the Floor ("Show on the Floor"). The projection
// moves to it with every file's identity (followCanonicalProjection), so the
// map is the same map at another branch, and nothing is journaled.
func (s *Server) handleCheckoutFocus(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var body struct {
		WorkspaceID string `json:"workspaceId"`
		RootID      string `json:"rootId"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil || body.WorkspaceID == "" || body.RootID == "" {
		jsonError(w, "workspaceId and rootId are required", http.StatusBadRequest)
		return
	}
	sqlDB, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	roots, err := db.GetActiveRoots(sqlDB, body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	found := false
	for _, root := range roots {
		if root.ID == body.RootID {
			found = true
		}
	}
	if !found {
		jsonError(w, "that checkout is not part of this project", http.StatusNotFound)
		return
	}
	s.mu.RLock()
	monitor, monitored := s.worktreeMonitors[body.WorkspaceID]
	s.mu.RUnlock()
	if !monitored {
		jsonError(w, "this project is not open", http.StatusConflict)
		return
	}
	// The map as it is now is the leaving branch's, before any file moves.
	if err := s.captureLiveBranch(sqlDB, body.WorkspaceID); err != nil {
		log.Printf("[archd] capture branch map before showing another checkout: %v", err)
	}
	if err := db.SetFocusedRoot(sqlDB, body.WorkspaceID, body.RootID); err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	s.invalidateCollisionCache(body.WorkspaceID)
	select {
	case monitor.resync <- struct{}{}:
	default: // one is already queued
	}
	jsonOK(w, map[string]any{"workspaceId": body.WorkspaceID, "rootId": body.RootID})
}

type nestedCacheEntry struct {
	folders   []string
	expiresAt time.Time
}

// cachedNestedRepositories walks a root for repositories at most every 30 s:
// repositories inside a project appear and disappear rarely.
func (s *Server) cachedNestedRepositories(root db.Root) []string {
	s.mu.RLock()
	entry, ok := s.nestedCache[root.ID]
	s.mu.RUnlock()
	if ok && time.Now().Before(entry.expiresAt) {
		return entry.folders
	}
	folders := s.nestedRepositories(root)
	s.mu.Lock()
	s.nestedCache[root.ID] = nestedCacheEntry{folders: folders, expiresAt: time.Now().Add(30 * time.Second)}
	s.mu.Unlock()
	return folders
}
