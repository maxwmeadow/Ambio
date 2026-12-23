package gitworktree

import (
	"context"
	"errors"
	"fmt"
	"os"
	"path/filepath"
	"strings"
	"time"
)

// Talking to a checkout's remote (docs/GIT_WORKFLOW.md stage 1): fetch, a
// fast-forward pull, push, and publishing a branch that has no upstream.
// These run only when the person asks. Git gets no terminal to prompt on, so
// a missing credential fails instead of waiting forever; saved credentials
// (a keychain, a credential manager, ssh-agent) work as in a terminal.

// SyncTimeout bounds one network operation.
const SyncTimeout = 2 * time.Minute

// SyncError is Git's refusal: the command that failed and Git's own words.
type SyncError struct {
	Args   []string
	Output string
	Err    error
}

func (e *SyncError) Error() string {
	if line := firstMeaningfulLine(e.Output); line != "" {
		return fmt.Sprintf("git %s: %s", strings.Join(e.Args, " "), line)
	}
	return fmt.Sprintf("git %s: %v", strings.Join(e.Args, " "), e.Err)
}

func (e *SyncError) Unwrap() error { return e.Err }

// firstMeaningfulLine is Git's first fatal or error line, else its first line.
func firstMeaningfulLine(output string) string {
	first := ""
	for _, line := range strings.Split(output, "\n") {
		line = strings.TrimSpace(line)
		if line == "" || strings.HasPrefix(line, "hint:") {
			continue
		}
		if strings.HasPrefix(line, "fatal:") || strings.HasPrefix(line, "error:") || strings.HasPrefix(line, "! [") {
			return line
		}
		if first == "" {
			first = line
		}
	}
	return first
}

// syncGit runs a Git command that may reach the network, with combined output
// kept for the explanation when Git refuses.
func syncGit(ctx context.Context, path string, args ...string) (string, error) {
	ctx, cancel := context.WithTimeout(ctx, SyncTimeout)
	defer cancel()
	command := gitCommand(ctx, path, args...)
	command.Env = append(os.Environ(), "GIT_TERMINAL_PROMPT=0", "GCM_INTERACTIVE=never")
	output, err := command.CombinedOutput()
	if ctx.Err() == context.DeadlineExceeded {
		return string(output), &SyncError{Args: args, Output: string(output), Err: fmt.Errorf("no answer from the remote within %s", SyncTimeout)}
	}
	if err != nil {
		return string(output), &SyncError{Args: args, Output: string(output), Err: err}
	}
	return string(output), nil
}

// Fetch updates the remote-tracking branches of the checkout's upstream remote
// (or every remote when the branch has none) and drops those whose branch was
// deleted on the remote, so the branch menu offers none that are gone. It
// never changes files or local branches.
func Fetch(ctx context.Context, path string) error {
	_, err := syncGit(ctx, path, "fetch", "--quiet", "--prune")
	return err
}

type syncTarget struct {
	remote, ref, tracking, url, pushRemote string
}

// Ask Git for the actual remote and source ref. Splitting "origin/main"
// ourselves would get remote names containing slashes and custom fetch
// mappings wrong. Never treat a local branch as a remote.
func trackedTarget(path, branch, upstream string) (syncTarget, error) {
	raw, err := gitOutput(path, "for-each-ref", "--format=%(upstream:short)%00%(upstream:remotename)%00%(upstream:remoteref)%00%(upstream)%00%(push:remotename)", "refs/heads/"+branch)
	if err != nil {
		return syncTarget{}, err
	}
	fields := strings.Split(strings.TrimRight(string(raw), "\r\n"), "\x00")
	if len(fields) != 5 || fields[0] != upstream || !strings.HasPrefix(fields[2], "refs/heads/") || !strings.HasPrefix(fields[3], "refs/remotes/") {
		return syncTarget{}, ErrReviewChanged
	}
	url, err := remoteURL(path, fields[1], false)
	return syncTarget{remote: fields[1], ref: fields[2], tracking: fields[3], url: url, pushRemote: fields[4]}, err
}

func remoteURL(path, remote string, push bool) (string, error) {
	if remote == "" || remote == "." || strings.HasPrefix(remote, "-") {
		return "", errors.New("Choose a configured remote first.")
	}
	args := []string{"remote", "get-url", "--all"}
	if push {
		args = append(args, "--push")
	}
	raw, err := gitOutput(path, append(args, remote)...)
	url := strings.TrimRight(string(raw), "\r\n")
	if err != nil || url == "" || strings.ContainsAny(url, "\r\n") {
		return "", errors.New("Ambio needs one address for this remote. Review the remote in Git.")
	}
	return url, nil
}

// Fetch first so a branch switch, upstream change or second fetch while
// waiting on the network cannot silently retarget the fast-forward.
func Pull(ctx context.Context, path string, head Head, upstream string) error {
	target, err := trackedTarget(path, head.Branch, upstream)
	if err != nil {
		return err
	}
	if _, err := syncGit(ctx, path, "fetch", "--quiet", "--no-recurse-submodules", target.remote, target.ref); err != nil {
		return err
	}
	current, err := trackedTarget(path, head.Branch, upstream)
	if err != nil || current != target {
		return ErrReviewChanged
	}
	raw, err := gitOutput(path, "rev-parse", "FETCH_HEAD^{commit}", target.tracking+"^{commit}")
	oids := strings.Fields(string(raw))
	if err != nil || len(oids) != 2 || oids[0] != oids[1] {
		return ErrReviewChanged
	}
	if err := CheckWriteTarget(path, head.Branch, &head); err != nil {
		return err
	}
	_, err = syncGit(ctx, path, "merge", "--ff-only", "--no-autostash", "--quiet", oids[0])
	return err
}

// Pin the source object and destination. A bare 'git push' can also
// publish other branches, tags or submodules according to local config.
func Push(ctx context.Context, path string, head Head, upstream, publishRemote string) error {
	var target syncTarget
	var err error
	if publishRemote != "" {
		target.remote, target.ref = publishRemote, "refs/heads/"+head.Branch
		target.url, err = remoteURL(path, publishRemote, false)
	} else {
		target, err = trackedTarget(path, head.Branch, upstream)
	}
	if err != nil {
		return err
	}
	pushURL, err := remoteURL(path, target.remote, true)
	if err != nil || pushURL != target.url || (target.pushRemote != "" && target.pushRemote != target.remote) {
		return errors.New("This remote has a separate push destination. Review it and push in Git.")
	}
	if err := CheckWriteTarget(path, head.Branch, &head); err != nil {
		return err
	}
	if head.Commit == "" {
		return errors.New("Make a commit before publishing this branch.")
	}
	_, err = syncGit(ctx, path, "push", "--quiet", "--no-follow-tags", "--recurse-submodules=no", target.remote, head.Commit+":"+target.ref)
	if err != nil {
		return err
	}
	if publishRemote == "" {
		if current, e := trackedTarget(path, head.Branch, upstream); e != nil || current != target {
			return errors.New("Git reported a successful push, but the remote settings changed. Check the destination in Git.")
		}
		return nil
	}
	// An object-id refspec cannot use --set-upstream. Link the reviewed
	// branch only after a confirmed push, even if HEAD switched meanwhile.
	if url, e := remoteURL(path, target.remote, false); e != nil || url != target.url || CheckWriteTarget(path, head.Branch, &head) != nil {
		return errors.New("Published the commit, but the checkout changed. Check tracking in Git.")
	}
	if _, err = gitOutput(path, "branch", "--set-upstream-to=refs/remotes/"+target.remote+"/"+head.Branch, head.Branch); err != nil {
		return errors.New("Published the commit, but Git could not set its upstream. Check tracking in Git.")
	}
	return nil
}

// Remote is one configured remote repository (name and fetch URL).
type Remote struct {
	Name string `json:"name"`
	URL  string `json:"url"`
}

// Remotes lists the repository's remote names.
func Remotes(path string) ([]string, error) {
	output, err := gitOutput(path, "remote")
	if err != nil {
		return nil, err
	}
	remotes := []string{}
	for _, line := range strings.Split(strings.TrimSpace(string(output)), "\n") {
		if line = strings.TrimSpace(line); line != "" {
			remotes = append(remotes, line)
		}
	}
	return remotes, nil
}

// ListRemotes lists each configured remote with its fetch URL (falling back to
// push URL when no fetch URL is present).
func ListRemotes(path string) ([]Remote, error) {
	output, err := gitOutput(path, "remote", "-v")
	if err != nil {
		return nil, err
	}
	remotes := []Remote{}
	byName := map[string]int{}
	for _, line := range strings.Split(strings.TrimSpace(string(output)), "\n") {
		if line == "" {
			continue
		}
		name, rest, ok := strings.Cut(line, "\t")
		if !ok {
			continue
		}
		url := rest
		isFetch := false
		if trimmed, hadSuffix := strings.CutSuffix(rest, " (fetch)"); hadSuffix {
			url, isFetch = trimmed, true
		} else if trimmed, hadSuffix := strings.CutSuffix(rest, " (push)"); hadSuffix {
			url = trimmed
		}
		name, url = strings.TrimSpace(name), strings.TrimSpace(url)
		if name == "" {
			continue
		}
		if index, seen := byName[name]; seen {
			if isFetch {
				remotes[index].URL = url
			}
			continue
		}
		byName[name] = len(remotes)
		remotes = append(remotes, Remote{Name: name, URL: url})
	}
	return remotes, nil
}

// ValidRemoteName reports whether Git accepts name as a remote name.
func ValidRemoteName(path, name string) bool {
	if name == "" || strings.HasPrefix(name, "-") || strings.ContainsAny(name, " \t\r\n\x00/\\") {
		return false
	}
	_, err := gitOutput(path, "check-ref-format", "refs/remotes/"+name+"/head")
	return err == nil
}

// ValidRemoteURL reports whether url is safe to pass to git remote add / set-url.
func ValidRemoteURL(rawURL string) bool {
	return rawURL != "" && !strings.HasPrefix(rawURL, "-") && !strings.ContainsAny(rawURL, "\r\n\x00")
}

// AddRemote links a remote repository to the checkout.
func AddRemote(ctx context.Context, path, name, rawURL string) error {
	if !ValidRemoteName(path, name) {
		return fmt.Errorf("%q is not a valid remote name", name)
	}
	if !ValidRemoteURL(rawURL) {
		return errors.New("a valid remote URL is required")
	}
	_, err := writeGit(ctx, path, "", "remote", "add", name, rawURL)
	return err
}

// SetRemoteURL updates an existing remote's URL.
func SetRemoteURL(ctx context.Context, path, name, rawURL string) error {
	if !ValidRemoteName(path, name) {
		return fmt.Errorf("%q is not a valid remote name", name)
	}
	if !ValidRemoteURL(rawURL) {
		return errors.New("a valid remote URL is required")
	}
	_, err := writeGit(ctx, path, "", "remote", "set-url", name, rawURL)
	return err
}

// RemoveRemote unlinks a remote from the checkout's configuration.
func RemoveRemote(ctx context.Context, path, name string) error {
	if !ValidRemoteName(path, name) {
		return fmt.Errorf("%q is not a valid remote name", name)
	}
	_, err := writeGit(ctx, path, "", "remote", "remove", name)
	return err
}

// PublishRemote is where a branch without an upstream would be published: the
// only remote, or "origin" when there are several. Empty when there is no
// obvious choice.
func PublishRemote(remotes []string) string {
	if len(remotes) == 1 {
		return remotes[0]
	}
	for _, remote := range remotes {
		if remote == "origin" {
			return remote
		}
	}
	return ""
}

// FetchedAt is when the repository last heard from a remote (Git writes
// FETCH_HEAD on every fetch and pull), or zero if it never has.
func FetchedAt(path string) time.Time {
	checkout, err := Locate(path)
	if err != nil {
		return time.Time{}
	}
	info, err := os.Stat(filepath.Join(checkout.GitDir, "FETCH_HEAD"))
	if err != nil || info.Size() == 0 {
		return time.Time{}
	}
	return info.ModTime()
}
