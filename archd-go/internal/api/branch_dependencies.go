package api

import (
	"fmt"
	"slices"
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
			entry.Requires[path], entry.Since = blob, root.HeadCommit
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
	if from.MergedInto != "" || from.Dismissed ||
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
	// The branch's commits are in the target, so its own tree says what
	// arrived. What the target did to a file afterwards is newer work on the
	// same file and holds nothing back.
	arrived := func(path, expected, since string) bool {
		relative, belongs := strings.CutPrefix(path, prefix)
		if !belongs {
			return false
		}
		key := e.checkout.Prefix + relative
		if blob := source[key]; blob != "" && (expected == "" || blob == expected) {
			return true
		}
		// The file went on changing before it was committed, or the branch
		// removed it: a commit since the decision still carried its code.
		base := since
		if base == "" {
			base = from.ForkCommit
		}
		if base == "" {
			return false
		}
		committed, err := gitworktree.CommittedPaths(e.checkout.TopLevel, base, e.source)
		if err != nil || !committed[key] {
			return false
		}
		// Older decisions do not say when they were made. Work still open in
		// the branch's checkout may be what one of them saw.
		return since != "" || !openInCheckout(roots, from.Branch, relative)
	}
	blocked := map[string]bool{}
	ready, held := db.SplitMapLayer(from.Layer, func(path, expected, since string) bool {
		if arrived(path, expected, since) {
			return true
		}
		blocked[path] = true
		return false
	})
	paths := make([]string, 0, len(blocked))
	for path := range blocked {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	return ready, held, paths, nil
}

// openInCheckout reports whether a file has uncommitted work in the branch's
// checkout. A checkout Git cannot read counts as open.
func openInCheckout(roots []db.Root, branch, path string) bool {
	for _, root := range roots {
		if branchKey(root) != branch {
			continue
		}
		changed, err := gitworktree.ChangedSince(root.Path, "HEAD")
		if err != nil || slices.Contains(changed, path) {
			return true
		}
	}
	return false
}

func waitingForCode(paths []string) string {
	files := paths[0]
	if len(paths) > 1 {
		files = fmt.Sprintf("%s and %d more files", paths[0], len(paths)-1)
		if len(paths) == 2 {
			files = paths[0] + " and 1 more file"
		}
	}
	return "Its other map changes wait for " + files + ", which the branch never committed as the map saw it. They come in by themselves once that is committed and merged."
}
