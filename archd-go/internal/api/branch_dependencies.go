package api

import (
	"fmt"
	"sort"
	"strings"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
)

// Record the checkout's evidence when a decision is first captured, not at
// merge time. A stash, a worktree removal or a discard can hide the original
// file by the time the branch tip reaches its parent.
func rememberMapDependencies(root db.Root, row db.BranchMap, next db.MapLayer, before, live db.MapModel) {
	rememberDependencies(root, row, next, before, live, "")
}

func rememberDependencies(root db.Root, row db.BranchMap, next db.MapLayer, before, live db.MapModel, prefix string) {
	if row.Parent == "" || detachedMap(row.Branch) || db.SameLayer(row.Layer, next) {
		return
	}
	paths := db.MapDependencyPaths(row.Layer, next, before, live)
	if len(paths) == 0 {
		return
	}
	record := func(path, blob string) {
		for _, key := range paths[path] {
			entry := next[key]
			if entry.Requires == nil {
				entry.Requires = map[string]string{}
			}
			entry.Requires[path] = blob
			next[key] = entry
		}
	}
	// If Git cannot answer, keep the decision locally for manual review.
	// Never lose a successful journal edit because a Git read failed.
	changed, err := gitworktree.ChangedSince(root.Path, root.HeadCommit)
	if err != nil {
		for path := range paths {
			record(path, "unknown")
		}
		return
	}
	var relevant []string
	for _, path := range changed {
		if len(paths[prefix+path]) > 0 {
			relevant = append(relevant, path)
		}
	}
	blobs, err := gitworktree.WorkingBlobs(root.Path, relevant)
	for _, path := range relevant {
		blob := blobs[path]
		if err != nil || blob == "" {
			blob = "unknown"
		}
		record(prefix+path, blob)
	}
}

// Only automatic merges use commit evidence. A deliberate map import and
// applying a run's uncommitted patch are separate, explicit user actions.
type mapMergeEvidence struct {
	checkout       gitworktree.Checkout
	source, target string
}

func (e mapMergeEvidence) verify(from, into db.BranchMap) error {
	if from.Parent != into.Branch || from.MergedInto != "" || from.Dismissed ||
		replacedBranch(from, e.checkout.ReadBranchOrigin(from.Branch)) ||
		replacedBranch(into, e.checkout.ReadBranchOrigin(into.Branch)) {
		return fmt.Errorf("the branch map changed while checking the merge")
	}
	tips, err := gitworktree.LocalTips(e.checkout.TopLevel)
	if err != nil {
		return err
	}
	if tips[from.Branch] != e.source || tips[into.Branch] != e.target {
		return fmt.Errorf("Git moved while checking the map. Ambio will check again")
	}
	return nil
}

func (e mapMergeEvidence) split(roots []db.Root, from, into db.BranchMap) (db.MapLayer, db.MapLayer, []string, error) {
	return e.splitAt(roots, from, into, "")
}

func (e mapMergeEvidence) splitAt(roots []db.Root, from, into db.BranchMap, prefix string) (db.MapLayer, db.MapLayer, []string, error) {
	if err := e.verify(from, into); err != nil {
		return nil, nil, nil, err
	}
	// A system-only change without local dependencies needs no tree walk.
	needsFiles := false
	for key, entry := range from.Layer {
		if _, file := db.MapKeyFile(key); file || len(entry.Requires) > 0 {
			needsFiles = true
			break
		}
	}
	if !needsFiles {
		return from.Layer, nil, nil, nil
	}
	source, err := cachedTree(e.checkout, e.source)
	if err != nil {
		return nil, nil, nil, err
	}
	target := source
	if e.source != e.target {
		target, err = cachedTree(e.checkout, e.target)
		if err != nil {
			return nil, nil, nil, err
		}
	}
	// Also guard old maps without saved evidence and a receiving checkout
	// where an uncommitted change currently occupies the path.
	dirty := map[string]bool{}
	for _, root := range roots {
		var tip string
		switch branchKey(root) {
		case from.Branch:
			tip = e.source
		case into.Branch:
			tip = e.target
		default:
			continue
		}
		changed, err := gitworktree.ChangedSince(root.Path, tip)
		if err != nil {
			return nil, nil, nil, err
		}
		for _, path := range changed {
			dirty[path] = true
		}
	}
	blocked := map[string]bool{}
	ready, held := db.SplitMapLayer(from.Layer, func(path, expected string) bool {
		relative, belongs := strings.CutPrefix(path, prefix)
		key := e.checkout.Prefix + relative
		blob := source[key]
		if !belongs || dirty[relative] || blob == "" || blob != target[key] || (expected != "" && blob != expected) {
			blocked[path] = true
			return false
		}
		return true
	})
	paths := make([]string, 0, len(blocked))
	for path := range blocked {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	return ready, held, paths, nil
}
