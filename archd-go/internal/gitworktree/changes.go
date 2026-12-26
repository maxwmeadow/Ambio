package gitworktree

import (
	"bytes"
	"errors"
	"fmt"
	"os/exec"
	"path/filepath"
	"sort"
	"strings"
)

// MergeBase returns the common ancestor used to measure each side's own
// branch changes. This is not conflict detection; it only defines the durable
// pre-merge window whose files Ambio projects onto semantic systems.
func MergeBase(worktreePath, leftCommit, rightCommit string) (string, error) {
	return remembered("merge-base", worktreePath, []string{leftCommit, rightCommit}, func() (string, error) {
		output, err := gitOutput(worktreePath, "merge-base", leftCommit, rightCommit)
		if err != nil {
			return "", err
		}
		base := strings.TrimSpace(string(output))
		if base == "" {
			return "", fmt.Errorf("git merge-base returned no commit")
		}
		return base, nil
	})
}

// CommittedChangedPaths lists files changed on head since base, relative to
// (and limited to) the worktree folder, which may be a subfolder of the
// repository. WorkingChangedPaths does the same.
func CommittedChangedPaths(worktreePath, base, head string) ([]string, error) {
	return committedPaths(worktreePath, base, head, "--find-renames")
}

func committedPaths(worktreePath, base, head, renames string) ([]string, error) {
	return remembered("diff "+renames, worktreePath, []string{base, head}, func() ([]string, error) {
		output, err := gitOutput(worktreePath, "diff", "--relative", "--name-only", "-z", renames, base+".."+head)
		if err != nil {
			return nil, err
		}
		return normalizedPaths(output), nil
	})
}

// ChangedOnBranch is ChangedSince for a caller that already holds the
// checkout's WorkingChangedPaths: what head committed since base, plus
// working. A file committed and then put back in the working folder is
// listed too, so the caller compares contents.
func ChangedOnBranch(worktreePath, base, head string, working []string) ([]string, error) {
	committed, err := committedPaths(worktreePath, base, head, "--no-renames")
	if err != nil {
		return nil, err
	}
	return mergePaths(committed, working), nil
}

// WorkingChangedPaths includes tracked staged/unstaged changes and untracked
// files. Agents often create a file before their first commit, and that must
// still participate in a pre-merge semantic collision. A staged rename lists
// both names, as an unstaged one does.
func WorkingChangedPaths(worktreePath string) ([]string, error) {
	tracked, err := gitOutput(worktreePath, "diff", "--relative", "--name-only", "-z", "--no-renames", "HEAD")
	if err != nil {
		return nil, err
	}
	untracked, err := gitOutput(
		worktreePath, "ls-files", "--others", "--exclude-standard", "-z",
	)
	if err != nil {
		return nil, err
	}
	return mergePaths(normalizedPaths(tracked), normalizedPaths(untracked)), nil
}

func gitOutput(worktreePath string, args ...string) ([]byte, error) {
	command := Command(worktreePath, args...)
	output, err := command.Output()
	if err != nil {
		// Git's own first line ("fatal: 'main' is already checked out at …")
		// is what a person can act on.
		var exit *exec.ExitError
		if errors.As(err, &exit) {
			if line, _, _ := strings.Cut(strings.TrimSpace(string(exit.Stderr)), "\n"); line != "" {
				return nil, fmt.Errorf("git %s in %s: %w: %s", strings.Join(args, " "), worktreePath, err, line)
			}
		}
		return nil, fmt.Errorf("git %s in %s: %w", strings.Join(args, " "), worktreePath, err)
	}
	return output, nil
}

func normalizedPaths(output []byte) []string {
	paths := make([]string, 0)
	for _, raw := range bytes.Split(output, []byte{0}) {
		if len(raw) == 0 {
			continue
		}
		paths = append(paths, filepath.ToSlash(filepath.Clean(string(raw))))
	}
	return mergePaths(paths)
}

func mergePaths(groups ...[]string) []string {
	seen := map[string]struct{}{}
	for _, paths := range groups {
		for _, path := range paths {
			if path != "" && path != "." {
				seen[path] = struct{}{}
			}
		}
	}
	paths := make([]string, 0, len(seen))
	for path := range seen {
		paths = append(paths, path)
	}
	sort.Strings(paths)
	return paths
}

// ChangedSince lists every path in the worktree folder that differs from
// base: committed and uncommitted changes, deletions and untracked files,
// relative to (and limited to) the folder. Renames appear as a deletion and an
// addition, which is how a map of files sees them.
func ChangedSince(worktreePath, base string) ([]string, error) {
	tracked, err := gitOutput(worktreePath, "diff", "--relative", "--name-only", "-z", "--no-renames", base)
	if err != nil {
		return nil, err
	}
	untracked, err := gitOutput(worktreePath, "ls-files", "--others", "--exclude-standard", "-z")
	if err != nil {
		return nil, err
	}
	return mergePaths(normalizedPaths(tracked), normalizedPaths(untracked)), nil
}

// IsAncestor reports whether commit is reachable from head: the branch it
// tips has been merged into head's.
func IsAncestor(worktreePath, commit, head string) bool {
	merged, err := remembered("is-ancestor", worktreePath, []string{commit, head}, func() (bool, error) {
		err := Command(worktreePath, "merge-base", "--is-ancestor", commit, head).Run()
		var exit *exec.ExitError
		if errors.As(err, &exit) && exit.ExitCode() == 1 {
			return false, nil // Git's answer; anything else is a failure to answer
		}
		return err == nil, err
	})
	return err == nil && merged
}

// CommittedPaths are the files that commits on head since base changed or
// removed, relative to the repository's top folder.
func CommittedPaths(worktreePath, base, head string) (map[string]bool, error) {
	return remembered("committed-paths", worktreePath, []string{base, head}, func() (map[string]bool, error) {
		output, err := gitOutput(worktreePath, "log", "--format=", "--name-only", "-z", "--no-renames", base+".."+head)
		if err != nil {
			return nil, err
		}
		paths := map[string]bool{}
		for _, path := range normalizedPaths(output) {
			paths[path] = true
		}
		return paths, nil
	})
}

// CountCommits counts the commits on head since base, or -1 when Git cannot.
func CountCommits(worktreePath, base, head string) int {
	output, err := gitOutput(worktreePath, "rev-list", "--count", base+".."+head)
	if err != nil {
		return -1
	}
	count := 0
	if _, err := fmt.Sscanf(strings.TrimSpace(string(output)), "%d", &count); err != nil {
		return -1
	}
	return count
}
