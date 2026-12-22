package gitworktree

import (
	"bytes"
	"context"
	"errors"
	"os"
	"path"
	"strings"
	"time"
)

// Committing from Ambio (docs/GIT_WORKFLOW.md stage 2): the checkout's changed
// files, staging and unstaging them, discarding a file's changes, and the
// commit itself. These run only when the person asks.

// CommitTimeout bounds one staging or commit command; hooks run inside it.
const CommitTimeout = 2 * time.Minute

// Change is one changed path in a checkout, relative to the checkout's folder,
// with Git's own one-letter states: Staged for the index against HEAD,
// Unstaged for the working tree against the index ("" when unchanged).
type Change struct {
	Path string `json:"path"`
	// From is a rename's or copy's original path.
	From       string `json:"from,omitempty"`
	Staged     string `json:"staged,omitempty"`
	Unstaged   string `json:"unstaged,omitempty"`
	Untracked  bool   `json:"untracked,omitempty"`
	Conflicted bool   `json:"conflicted,omitempty"`
}

// ReadChanges lists every changed path in the checkout's folder, untracked
// files one by one, as the person would stage them.
func ReadChanges(dir string) ([]Change, error) {
	prefixOutput, err := gitOutput(dir, "rev-parse", "--show-prefix")
	if err != nil {
		return nil, err
	}
	output, err := gitOutput(dir, "status", "--porcelain=v2", "-z", "--untracked-files=all", "--", ".")
	if err != nil {
		return nil, err
	}
	return parseChanges(output, strings.TrimSpace(string(prefixOutput))), nil
}

// ReadIgnored lists what .gitignore leaves out of the checkout's folder,
// relative to it. A folder ignored as a whole is one entry ending in "/".
func ReadIgnored(dir string) ([]string, error) {
	output, err := gitOutput(dir, "ls-files", "--others", "--ignored", "--exclude-standard", "--directory", "-z")
	if err != nil {
		return nil, err
	}
	ignored := []string{}
	for _, raw := range bytes.Split(output, []byte{0}) {
		if len(raw) > 0 {
			ignored = append(ignored, string(raw))
		}
	}
	return ignored, nil
}

// parseChanges reads `git status --porcelain=v2 -z`, whose paths are relative
// to the repository; prefix is the checkout folder's place in it.
func parseChanges(output []byte, prefix string) []Change {
	relative := func(name string) (string, bool) {
		if prefix == "" {
			return name, true
		}
		if !strings.HasPrefix(name, prefix) {
			return "", false
		}
		return strings.TrimPrefix(name, prefix), true
	}
	state := func(letter byte) string {
		if letter == '.' {
			return ""
		}
		return string(letter)
	}
	changes := []Change{}
	fields := bytes.Split(output, []byte{0})
	for index := 0; index < len(fields); index++ {
		field := string(fields[index])
		var change Change
		var name string
		switch {
		case strings.HasPrefix(field, "1 "):
			parts := strings.SplitN(field, " ", 9)
			if len(parts) < 9 {
				continue
			}
			change.Staged, change.Unstaged, name = state(parts[1][0]), state(parts[1][1]), parts[8]
		case strings.HasPrefix(field, "2 "):
			parts := strings.SplitN(field, " ", 10)
			if len(parts) < 10 || index+1 >= len(fields) {
				continue
			}
			change.Staged, change.Unstaged, name = state(parts[1][0]), state(parts[1][1]), parts[9]
			index++
			if from, ok := relative(string(fields[index])); ok {
				change.From = from
			}
		case strings.HasPrefix(field, "u "):
			parts := strings.SplitN(field, " ", 11)
			if len(parts) < 11 {
				continue
			}
			change.Conflicted, change.Unstaged, name = true, "U", parts[10]
		case strings.HasPrefix(field, "? "):
			change.Untracked, change.Unstaged, name = true, "U", strings.TrimPrefix(field, "? ")
		default:
			continue
		}
		var ok bool
		if change.Path, ok = relative(name); ok && change.Path != "" {
			changes = append(changes, change)
		}
	}
	return changes
}

// SafePath reports whether name is a plain path inside the checkout folder,
// which a Git pathspec cannot read as an option or reach outside the folder.
func SafePath(name string) bool {
	if name == "" || strings.HasPrefix(name, "-") || strings.HasPrefix(name, "/") || strings.HasPrefix(name, ":") ||
		strings.ContainsAny(name, "\\\x00") || len(name) > 1 && name[1] == ':' {
		return false
	}
	for _, part := range strings.Split(path.Clean(name), "/") {
		if part == ".." {
			return false
		}
	}
	return true
}

// writeGit runs a Git command that changes the checkout, with its combined
// output kept for the explanation when Git refuses. Git has no terminal to
// prompt on, so a hook or signing step that would ask fails instead of
// waiting.
func writeGit(ctx context.Context, dir string, stdin string, args ...string) (string, error) {
	return writeIndexGit(ctx, dir, "", stdin, args...)
}

func writeIndexGit(ctx context.Context, dir, index, stdin string, args ...string) (string, error) {
	return runWrite(ctx, dir, index, stdin, nil, args...)
}

func runWrite(ctx context.Context, dir, index, stdin string, env []string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, CommitTimeout)
	defer cancel()
	command := gitCommand(ctx, dir, args...)
	command.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GCM_INTERACTIVE=never")
	command.Env = append(command.Env, env...)
	if index != "" {
		command.Env = append(command.Env, "GIT_INDEX_FILE="+index)
	}
	if stdin != "" {
		command.Stdin = strings.NewReader(stdin)
	}
	output, err := command.CombinedOutput()
	if ctx.Err() == context.DeadlineExceeded {
		return string(output), &SyncError{Args: args, Output: string(output), Err: errors.New("git did not finish in time")}
	}
	if err != nil {
		return string(output), &SyncError{Args: args, Output: string(output), Err: err}
	}
	return string(output), nil
}

// Pass the whole selection through stdin so large Windows selections stay literal.
func writePaths(ctx context.Context, dir, index string, paths []string, args ...string) error {
	if len(paths) == 0 {
		return errors.New("no Git paths selected")
	}
	for _, name := range paths {
		if !SafePath(name) || path.Clean(name) != name || name == "." {
			return errors.New("invalid Git path")
		}
	}
	input := strings.Join(literal(paths), "\x00") + "\x00"
	_, err := writeIndexGit(ctx, dir, index, input, append(args, "--pathspec-from-file=-", "--pathspec-file-nul")...)
	return err
}

// literal marks each path as a literal pathspec, so a name with * or ? in it
// means only that file.
func literal(paths []string) []string {
	out := make([]string, len(paths))
	for index, name := range paths {
		out[index] = ":(literal)" + name
	}
	return out
}
