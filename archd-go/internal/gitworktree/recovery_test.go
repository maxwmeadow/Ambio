package gitworktree

import (
	"errors"
	"os"
	"path/filepath"
	"testing"
)

func TestRecoveryIsPrivateToLinkedWorktree(t *testing.T) {
	primary, branch, _ := gitChangeFixture(t)
	checkout, err := Locate(branch)
	if err != nil {
		t.Fatal(err)
	}
	head, err := checkout.ReadHead()
	if err != nil {
		t.Fatal(err)
	}
	w := ReviewedWrite{checkout: checkout, head: head}
	tmp, err := os.MkdirTemp(checkout.GitDir, "ambio-index-")
	if err != nil {
		t.Fatal(err)
	}
	finish, err := w.recordWrite(tmp, "stage")
	if err != nil {
		t.Fatal(err)
	}
	if pending, err := PendingWrite(branch); err != nil || pending != nil {
		t.Fatalf("live write: %v %v", pending, err)
	}
	finish(true)
	if pending, err := PendingWrite(primary); err != nil || pending != nil {
		t.Fatalf("other worktree: %v %v", pending, err)
	}
	old, err := PendingWrite(filepath.Join(branch, "shared"))
	if err != nil || old == nil || old.Action != "stage" || old.Branch != head.Branch {
		t.Fatalf("recovery via subfolder: %+v %v", old, err)
	}
	runGit(t, branch, "commit", "--allow-empty", "-m", "later")
	if err := AcknowledgeWrite(branch, old.Revision); !errors.Is(err, ErrReviewChanged) {
		t.Fatalf("stale recovery: %v", err)
	}
	fresh, err := PendingWrite(branch)
	if err != nil || fresh == nil || fresh.Current == old.Current {
		t.Fatalf("stale HEAD: %+v %v", fresh, err)
	}
	if err := AcknowledgeWrite(branch, fresh.Revision); err != nil {
		t.Fatal(err)
	}
	if pending, err := PendingWrite(branch); err != nil || pending != nil {
		t.Fatalf("receipt survived: %v %v", pending, err)
	}
}

func TestRecoveryDamagedRecordStaysVisible(t *testing.T) {
	primary, _, _ := gitChangeFixture(t)
	path := filepath.Join(primary, ".git", receiptName)
	writeGitFile(t, primary, ".git/"+receiptName, "{")
	pending, err := PendingWrite(primary)
	if err != nil || pending == nil || pending.Problem == "" || pending.Revision != "" {
		t.Fatalf("invalid record: %+v %v", pending, err)
	}
	if err := AcknowledgeWrite(primary, ""); !errors.Is(err, ErrReviewChanged) {
		t.Fatal(err)
	}
	if data, err := os.ReadFile(path); err != nil || string(data) != "{" {
		t.Fatal("damaged record was changed")
	}
}
