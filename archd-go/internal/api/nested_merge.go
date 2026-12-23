package api

import (
	"crypto/sha256"
	"database/sql"
	"encoding/json"
	"fmt"
	"maps"
	"path/filepath"
	"slices"
	"strings"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
)

// A nested merge only ever writes to the active checkout of its own
// repository. Git evidence uses repo paths, the Floor uses project paths.
type nestedReview struct {
	source      db.NestedMergeSource
	live        db.MapModel
	ready, held db.MapLayer
	evidence    mapMergeEvidence
	summary     branchMapSummary
	clashes     []branchMapConflictGroup
}

func (s *Server) nestedReviews(database *sql.DB, root db.Root) ([]nestedReview, error) {
	if err := verifyBindings(database, root); err != nil {
		return nil, err
	}
	sources, err := db.NestedMergeSources(database, root.ID)
	if err != nil || len(sources) == 0 {
		return nil, err
	}
	folders := s.cachedNestedRepositories(root)
	var reviews []nestedReview
	var live db.MapModel
	for _, source := range sources {
		folder, from, into := source.Folder, source.From, source.Into
		if !slices.Contains(folders, folder) || detachedMap(into.Branch) {
			continue
		}
		path := filepath.Join(root.Path, filepath.FromSlash(folder))
		checkout, err := gitworktree.Locate(path)
		if err != nil || checkout.Prefix != "" {
			continue
		}
		head, err := checkout.ReadHead()
		if err != nil || head.Branch != into.Branch || replacedBranch(into, checkout.ReadBranchOrigin(into.Branch)) {
			continue
		}
		tips, err := gitworktree.LocalTips(path)
		if err != nil {
			return nil, err
		}
		tip := tips[from.Branch]
		if tips[into.Branch] != head.Commit || head.Commit == "" {
			continue
		}
		archived := strings.HasPrefix(from.Branch, "@old:")
		gone := archived || tip == "" || replacedBranch(from, checkout.ReadBranchOrigin(from.Branch))
		if gone && !archived {
			key, err := db.ArchiveNestedBranch(database, root.ID, folder, from.Branch)
			if err != nil {
				return nil, err
			}
			source.From.Branch, from.Branch = key, key
			archived = true
			tip = ""
		}
		if !gone && (from.ForkCommit == "" || tip == from.ForkCommit || !gitworktree.IsAncestor(path, tip, head.Commit)) {
			continue
		}
		if live == nil {
			live, _, err = db.ReadLiveMap(database, root.WorkspaceID, root.ID)
			if err != nil {
				return nil, err
			}
		}
		label := from.Branch
		if archived {
			label, _, _ = strings.Cut(strings.TrimPrefix(label, "@old:"), ":")
			label = "previous " + label
		}
		summary := branchMapSummary{Branch: folder + " / " + label, Parent: folder + " / " + into.Branch, Gone: gone, RootIDs: []string{}}
		e := mapMergeEvidence{checkout: checkout, source: tip, target: head.Commit}
		var ready, held db.MapLayer
		if gone {
			// Missing refs can only be brought in by a deliberate review.
			ready, _ = db.SplitMapLayer(from.Layer, func(string, string) bool { return true })
		} else {
			var blocked []string
			ready, held, blocked, err = e.splitAt([]db.Root{{Path: path, Branch: into.Branch, HeadCommit: head.Commit}}, from, into, folder+"/")
			if err != nil {
				return nil, err
			}
			if len(blocked) > 0 {
				summary.MergeError = "Waiting for matching committed contents in " + blocked[0] + ". Ambio will retry."
			}
		}
		if len(ready) == 0 && len(held) == 0 {
			continue
		}
		if err := db.AcceptNestedIndexedFiles(database, root, source, ready, live); err != nil {
			return nil, err
		}
		summary.Systems, summary.Created, summary.Files, summary.Renamed = layerTouches(from.Layer, live)
		// A choice must still refer to the same branches, tips and map.
		raw, _ := json.Marshal([]any{source.Folder, from.Branch, from.Origin, into.Branch, into.Origin, tip, head.Commit, from.Layer, live, ready})
		summary.Revision = fmt.Sprintf("%x", sha256.Sum256(raw))
		plan := db.PlanMapMerge(ready, live)
		for i := range plan.Conflicts {
			plan.Conflicts[i].From, plan.Conflicts[i].Into = summary.Branch, summary.Parent
		}
		var clashes []branchMapConflictGroup
		if len(plan.Conflicts) > 0 {
			base := db.MapLayer{}
			for key, value := range live {
				base[key] = db.LayerEntry{To: value}
			}
			clashes = groupConflicts(plan.Conflicts, map[string]db.BranchMap{
				summary.Parent: {Layer: base}, summary.Branch: {Parent: summary.Parent, Layer: ready},
			})
			for i := range clashes {
				clashes[i].Revision += summary.Revision
			}
		}
		reviews = append(reviews, nestedReview{
			source: source, live: live, ready: ready, held: held,
			evidence: e, summary: summary, clashes: clashes,
		})
	}
	return reviews, nil
}

func (s *Server) applyNestedReview(database *sql.DB, root db.Root, review nestedReview, choice string, keys []string) (branchMergeResult, error) {
	from, into := review.source.From, review.source.Into
	result := branchMergeResult{From: review.summary.Branch, Into: review.summary.Parent}
	remaining := review.held
	layer := review.ready
	if choice == "ours" || choice == "theirs" {
		// Resolve just the reviewed subject. Other subjects, including
		// independent conflicts, retain their original merge bases.
		remaining = maps.Clone(from.Layer)
		layer = db.MapLayer{}
		for _, key := range keys {
			if choice == "theirs" {
				layer[key] = db.LayerEntry{From: review.live[key], To: review.ready[key].To}
			}
			delete(remaining, key)
		}
		// A placement choice may point at a newly created system. Bring
		// its definition and new ancestors in with the placement, without
		// accepting unrelated decisions from the same branch.
		if choice == "theirs" {
			db.IncludeNestedDestinations(layer, review.ready, review.live)
			for key := range layer {
				delete(remaining, key)
			}
		}
	}
	plan := db.PlanMapMerge(layer, review.live)
	head, err := review.evidence.checkout.ReadHead()
	if err != nil || head.Branch != into.Branch || head.Commit != review.evidence.target {
		return result, fmt.Errorf("the repository switched while reviewing the map")
	}
	if !review.summary.Gone {
		if err := review.evidence.verify(from, into); err != nil {
			return result, err
		}
	}
	result.Applied, err = db.ApplyNestedMerge(database, root, review.source, review.live, plan, remaining, review.evidence.source, choice == "dismiss")
	if err == nil {
		s.broadcastBranchMaps(root.WorkspaceID, result.Into)
		if result.Applied > 0 {
			s.broadcastLiveMap(database, root.WorkspaceID)
		}
	}
	return result, err
}

// Called with the branch lock held, after the index has settled. Retry
// deferred changes from the ordinary merge poll as well as on HEAD moves.
func (s *Server) mergeNestedLocked(database *sql.DB, root db.Root) error {
	// Each successful write invalidates all reviews of the combined Floor.
	// Re-read before the next write and try each source at most once per pass.
	tried := map[string]bool{}
	for {
		reviews, err := s.nestedReviews(database, root)
		if err != nil {
			return err
		}
		reserved := map[string]bool{}
		for _, review := range reviews {
			for _, clash := range review.clashes {
				for _, key := range clash.Keys {
					reserved[mapSubject(key)] = true
				}
			}
		}
		applied := false
	nextSource:
		for _, review := range reviews {
			name := review.summary.Branch
			if tried[name] || review.summary.Gone || len(review.clashes) > 0 || len(review.ready) == 0 {
				continue
			}
			for key := range review.ready {
				if reserved[mapSubject(key)] {
					continue nextSource
				}
			}
			tried[name] = true
			if _, err := s.applyNestedReview(database, root, review, "", nil); err != nil {
				s.reportMapMergeFailure(root.WorkspaceID, name, err)
				continue
			}
			s.branchMaps.mu.Lock()
			delete(s.branchMaps.mergeErrors[root.WorkspaceID], name)
			s.branchMaps.mu.Unlock()
			applied = true
			break
		}
		if !applied {
			return nil
		}
	}
}

func (s *Server) nestedMapView(database *sql.DB, root db.Root) (map[string]any, error) {
	reviews, err := s.nestedReviews(database, root)
	if err != nil {
		return nil, err
	}
	summaries := []branchMapSummary{}
	conflicts := []branchMapConflictGroup{}
	for _, review := range reviews {
		summary := review.summary
		s.branchMaps.mu.Lock()
		if failure := s.branchMaps.mergeErrors[root.WorkspaceID][summary.Branch]; failure != "" {
			summary.MergeError = failure
		}
		s.branchMaps.mu.Unlock()
		summaries = append(summaries, summary)
		conflicts = append(conflicts, review.clashes...)
	}
	return map[string]any{"enabled": true, "nested": true, "branches": summaries, "conflicts": conflicts}, nil
}

func (s *Server) decideNestedLocked(database *sql.DB, workspaceID, label, revision, choice string, keys []string) (branchMergeResult, error) {
	root, _, err := s.focusedRoot(database, workspaceID)
	if err != nil {
		return branchMergeResult{}, err
	}
	if branchKey(root) != "" {
		return branchMergeResult{}, fmt.Errorf("this is no longer a folder of repositories")
	}
	if err := s.captureNestedLocked(database, workspaceID); err != nil {
		return branchMergeResult{}, err
	}
	reviews, err := s.nestedReviews(database, root)
	if err != nil {
		return branchMergeResult{}, err
	}
	for _, review := range reviews {
		if choice == "dismiss" || choice == "merge" {
			if !review.summary.Gone || review.summary.Branch != label || review.summary.Revision != revision {
				continue
			}
			return s.applyNestedReview(database, root, review, choice, nil)
		}
		for _, clash := range review.clashes {
			if clash.Into == label && clash.Revision == revision && slices.Equal(clash.Keys, keys) {
				return s.applyNestedReview(database, root, review, choice, keys)
			}
		}
	}
	return branchMergeResult{}, fmt.Errorf("this map choice changed. Review the current branches and try again")
}
