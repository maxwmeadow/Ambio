package api

import (
	"net/http"
	"path/filepath"
	"testing"

	"ambio.local/archd/internal/db"
)

func TestGitReadinessNestedBranch(t *testing.T) {
	t.Parallel()
	parent := t.TempDir()
	web := filepath.Join(parent, "web")
	for _, repo := range []string{web, filepath.Join(parent, "api")} {
		writeRepoFile(t, repo, "shared.go", "package demo\nfunc Run() {}\n")
		runWorktreeGit(t, repo, "init", "-b", "main")
		runWorktreeGit(t, repo, "config", "user.email", "ambio-test@example.com")
		runWorktreeGit(t, repo, "config", "user.name", "Ambio Test")
		runWorktreeGit(t, repo, "add", ".")
		runWorktreeGit(t, repo, "commit", "-m", "base")
	}
	runWorktreeGit(t, web, "checkout", "-b", "feature")
	writeCheckoutFile(t, web, "cart.go", "package demo\nfunc Cart() {}\n")
	runWorktreeGit(t, web, "add", "cart.go")
	runWorktreeGit(t, web, "commit", "-m", "cart")
	api := filepath.Join(parent, "api")
	runWorktreeGit(t, api, "checkout", "-b", "feature")
	commitFile(t, api, "price.go", "package demo\nfunc Price() {}\n", "price")
	s := auditOpen(t, parent)
	fileID := func(path string) string {
		t.Helper()
		rows := branchQuery(t, s, "", "SELECT id FROM files WHERE rel_path=? OR rel_path=?", path, filepath.FromSlash(path))
		if len(rows) != 1 {
			t.Fatalf("missing %s: %v", path, rows)
		}
		return rows[0]["id"].(string)
	}
	editMap(t, s, "", auditHuman,
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "pricing", Name: "Pricing", FileIDs: []string{fileID("api/price.go")}},
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "shared", Name: "Shared", FileIDs: []string{fileID("web/shared.go"), fileID("api/shared.go")}})
	rows := branchQuery(t, s, web, "SELECT id FROM files WHERE rel_path = ? OR rel_path = ?", "web/cart.go", filepath.Join("web", "cart.go"))
	if len(rows) != 1 {
		t.Fatalf("expected one cart file, got %v", rows)
	}
	editMap(t, s, web, auditAgent, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "cart", Name: "Cart", FileIDs: []string{rows[0]["id"].(string)}})
	postRun(t, s.handleSwitchBranch, "/api/checkouts/switch", map[string]any{"workspaceId": "ws", "repository": "web", "branch": "main"}, http.StatusOK)
	settleCheckout(s)
	if rows := branchQuery(t, s, "", "SELECT id FROM files WHERE rel_path LIKE '%cart.go'"); len(rows) != 0 {
		t.Fatal("cart.go still indexed on main")
	}
	if name := liveSystemName(t, s, "cart"); name != "" {
		t.Fatalf("cart.go disappeared but %q remained on web/main, map state %v", name, branchMapsView(t, s))
	}

	check := func(server *Server, cart, price string) {
		t.Helper()
		for id, want := range map[string]string{"pricing": price, "cart": cart, "shared": "Shared"} {
			if got := liveSystemName(t, server, id); got != want {
				t.Fatalf("%s=%q want %q", id, got, want)
			}
		}
		rows := branchQuery(t, server, "", "SELECT system_id FROM files WHERE rel_path LIKE '%shared.go' AND system_id='shared'")
		if len(rows) != 2 {
			t.Fatalf("shared files lost: %v", rows)
		}
	}
	check(s, "", "Pricing")
	s.closeDB("ws")
	runWorktreeGit(t, web, "switch", "feature")
	runWorktreeGit(t, api, "switch", "main")
	reopened := openCheckoutServer(t, s.dataDir, parent)
	t.Cleanup(func() { reopened.closeDB("ws") })
	settleCheckout(reopened)
	check(reopened, "Cart", "")
	if rows := branchQuery(t, reopened, "", "SELECT id FROM files WHERE rel_path LIKE '%cart.go' AND system_id='cart'"); len(rows) != 1 {
		t.Fatalf("cart assignment missing: %v", rows)
	}
	// The new branch points at the very same commit and inherits its parent.
	// Only the web-specific rename should disappear on the return trip.
	runWorktreeGit(t, web, "switch", "-c", "checkout-flow")
	reopened.resyncWorktrees("ws")
	settleCheckout(reopened)
	check(reopened, "Cart", "")
	changes := editMap(t, reopened, "", auditHuman,
		db.MeaningEdit{Op: db.MeaningRename, SystemID: "cart", Name: "Checkout"},
		db.MeaningEdit{Op: db.MeaningRename, SystemID: "shared", Name: "Accounts"})
	postRun(t, reopened.handleSwitchBranch, "/api/checkouts/switch", map[string]any{"workspaceId": "ws", "repository": "web", "branch": "feature"}, http.StatusOK)
	settleCheckout(reopened)
	if cart, shared := liveSystemName(t, reopened, "cart"), liveSystemName(t, reopened, "shared"); cart != "Cart" || shared != "Accounts" {
		t.Fatalf("on returning to feature got cart=%q shared=%q", cart, shared)
	}
	// Even identical current values do not make two edits interchangeable.
	other := editMap(t, reopened, "", auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: "cart", Name: "Checkout"})
	if response := undoEdits(t, reopened, changes); response.Code != http.StatusConflict || liveSystemName(t, reopened, "shared") != "Accounts" || liveSystemName(t, reopened, "cart") != "Checkout" {
		t.Fatalf("cross-branch undo did not stop atomically: %d %s", response.Code, response.Body.String())
	}
	if response := undoEdits(t, reopened, other); response.Code != http.StatusOK || liveSystemName(t, reopened, "cart") != "Cart" {
		t.Fatalf("same-branch undo failed: %d %s", response.Code, response.Body.String())
	}
	sharedEdit := db.MeaningResult{Changes: changes.Changes[1:]}
	if response := undoEdits(t, reopened, sharedEdit); response.Code != http.StatusOK || liveSystemName(t, reopened, "shared") != "Shared" {
		t.Fatalf("shared undo failed: %d %s", response.Code, response.Body.String())
	}
}
