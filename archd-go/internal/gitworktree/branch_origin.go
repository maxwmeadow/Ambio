package gitworktree

import (
	"bufio"
	"crypto/sha256"
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// BranchOrigin describes the first update of a local ref. A reset, rebase
// or ordinary commit appends to the log without changing this record.
type BranchOrigin struct {
	ID, Commit, Source string
	stamp              string
}

// ReadBranchOrigin returns no evidence for missing, expired or unsupported
// reflogs. Never treat the oldest *remaining* commit as a new branch.
func (c Checkout) ReadBranchOrigin(branch string) BranchOrigin {
	if !filepath.IsLocal(branch) || strings.Contains(branch, "..") || strings.ContainsAny(branch, "\\:") {
		return BranchOrigin{}
	}
	file, err := os.Open(filepath.Join(c.CommonDir, "logs", "refs", "heads", filepath.FromSlash(branch)))
	if err != nil {
		return BranchOrigin{}
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	if !scanner.Scan() {
		return BranchOrigin{}
	}
	line := scanner.Text()
	identity, message, ok := strings.Cut(line, "\t")
	fields := strings.Fields(identity)
	if !ok || len(fields) < 5 || !isObjectName(fields[0]) || strings.Trim(fields[0], "0") != "" || !isObjectName(fields[1]) {
		return BranchOrigin{}
	}
	source, created := strings.CutPrefix(message, "branch: Created from ")
	if !created {
		source = ""
	}
	return BranchOrigin{
		ID: fmt.Sprintf("%x", sha256.Sum256([]byte(line))), Commit: fields[1],
		Source: strings.TrimPrefix(source, "refs/heads/"), stamp: strings.Join(fields[2:], " "),
	}
}

// CreationParent resolves "Created from HEAD" only against the checkout
// that actually moved from the same commit, by the same user at that time.
// A later checkout of an existing branch says nothing about its parent.
func (c Checkout) CreationParent(branch string, origin BranchOrigin) string {
	if origin.Source != "HEAD" {
		return origin.Source
	}
	file, err := os.Open(filepath.Join(c.GitDir, "logs", "HEAD"))
	if err != nil {
		return ""
	}
	defer file.Close()
	scanner := bufio.NewScanner(file)
	for scanner.Scan() {
		identity, message, _ := strings.Cut(scanner.Text(), "\t")
		move, ok := strings.CutPrefix(message, "checkout: moving from ")
		from, to, found := strings.Cut(move, " to ")
		if !ok || !found || to != branch {
			continue
		}
		fields := strings.Fields(identity)
		if len(fields) >= 5 && fields[0] == origin.Commit && fields[1] == origin.Commit && strings.Join(fields[2:], " ") == origin.stamp {
			return from
		}
	}
	return ""
}

// LocalTips distinguishes a deleted branch from a failed Git command. Use
// full refs so a tag of the same name does not change the result.
func LocalTips(path string) (map[string]string, error) {
	out, err := gitOutput(path, "for-each-ref", "--format=%(refname) %(objectname)", "refs/heads/")
	if err != nil {
		return nil, err
	}
	tips := map[string]string{}
	for _, line := range strings.Split(strings.TrimSpace(string(out)), "\n") {
		if line == "" {
			continue
		}
		ref, commit, ok := strings.Cut(line, " ")
		name, local := strings.CutPrefix(ref, "refs/heads/")
		if !ok || !local || !isObjectName(commit) {
			return nil, fmt.Errorf("invalid local branch listing in %s", path)
		}
		tips[name] = commit
	}
	return tips, nil
}
