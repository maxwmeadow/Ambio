package api

import (
	"database/sql"
	"net/http"
	"os"
	"path/filepath"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/hub"
	"ambio.local/archd/internal/runtime"
)

func TestRepositoryIdentityMove(t *testing.T) {
	s, web := nestedFixture(t)
	parent := filepath.Dir(web)
	original := nestedFile(t, s, "web/shared.go")
	nestedSwitch(t, s, web, "switch", "-c", "feature")
	edit := editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: "web", Name: "Shop"})
	s.closeDB("ws")
	moved := filepath.Join(parent, "Client UI")
	if err := os.Rename(web, moved); err != nil {
		t.Fatal(err)
	}
	reopened := openCheckoutServer(t, s.dataDir, parent)
	t.Cleanup(func() { reopened.closeDB("ws") })
	settleCheckout(reopened)
	if got := nestedFile(t, reopened, "Client UI/shared.go"); got != original {
		t.Fatalf("file id %s became %s", original, got)
	}
	nestedSwitch(t, reopened, moved, "switch", "main")
	if name := liveSystemName(t, reopened, "web"); name != "web system" {
		t.Fatalf("main inherited %q", name)
	}
	nestedSwitch(t, reopened, moved, "switch", "feature")
	if name := liveSystemName(t, reopened, "web"); name != "Shop" {
		t.Fatalf("lost feature name %q", name)
	}
	if response := undoEdits(t, reopened, edit); response.Code != http.StatusOK {
		t.Fatalf("undo after move: %s", response.Body.String())
	}
	if name := liveSystemName(t, reopened, "api"); name != "api system" {
		t.Fatal(name)
	}
}

func TestRepositoryIdentityReplacement(t *testing.T) {
	s, web := nestedFixture(t)
	parent := filepath.Dir(web)
	s.closeDB("ws")
	saved := filepath.Join(t.TempDir(), "original")
	if err := os.Rename(web, saved); err != nil {
		t.Fatal(err)
	}
	runWorktreeGit(t, parent, "clone", saved, web)
	reopened := openCheckoutServer(t, s.dataDir, parent)
	t.Cleanup(func() { reopened.closeDB("ws") })
	settleCheckout(reopened)
	database, err := reopened.dbFor("ws")
	if err != nil {
		t.Fatal(err)
	}
	if _, _, err := reopened.sourceControlCheckout(database, "ws", "web", true); err == nil {
		t.Fatal("allowed writes to the replacement checkout")
	}
	if err := reopened.captureNestedLocked(database, "ws"); err == nil {
		t.Fatal("accepted map edits for a different checkout")
	}
	review := func() string {
		snapshot, err := reopened.buildCheckouts(database, "ws", 0)
		if err != nil || len(snapshot.RepositoryIssues) != 1 || len(snapshot.RepositoryIssues[0].Choices) != 1 {
			t.Fatalf("unexpected review: %+v %v", snapshot.RepositoryIssues, err)
		}
		issue := snapshot.RepositoryIssues[0]
		if !issue.Replaced || issue.Folder != "web" || issue.Choices[0].Folder != "web" {
			t.Fatalf("wrong destination: %+v", issue)
		}
		return issue.Choices[0].Revision
	}
	stale := review()
	if err := os.Rename(web, filepath.Join(t.TempDir(), "other")); err != nil {
		t.Fatal(err)
	}
	runWorktreeGit(t, parent, "clone", saved, web)
	reconnect := func(revision string, status int) {
		postRun(t, reopened.handleReconnectRepository, "/api/checkouts/reconnect", map[string]any{"workspaceId": "ws", "revision": revision}, status)
	}
	reconnect(stale, http.StatusConflict)
	stale = review()
	runWorktreeGit(t, web, "switch", "-c", "other")
	reconnect(stale, http.StatusConflict)
	runWorktreeGit(t, web, "switch", "main")
	reconnect(review(), http.StatusOK)
	settleCheckout(reopened)
	if _, _, err := reopened.sourceControlCheckout(database, "ws", "web", true); err != nil {
		t.Fatal(err)
	}
	if liveSystemName(t, reopened, "api") != "api system" {
		t.Fatal("changed sibling")
	}
	if liveSystemName(t, reopened, "web") != "web system" || len(branchQuery(t, reopened, "", "SELECT id FROM files WHERE system_id='web'")) != 1 {
		t.Fatal("confirmed reconnect lost the saved map")
	}
}

func TestRepositoryIdentityNestedNameReuseWithoutReflog(t *testing.T) {
	s, web := nestedFixture(t)
	runWorktreeGit(t, web, "config", "core.logAllRefUpdates", "false")
	nestedSwitch(t, s, web, "switch", "-c", "scratch")
	edit := editMap(t, s, web, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: "web", Name: "Draft"})
	nestedSwitch(t, s, web, "switch", "main")
	runWorktreeGit(t, web, "branch", "-D", "scratch")
	if rows := branchMapsView(t, s)["branches"].([]any); len(rows) != 1 {
		t.Fatalf("missing recovery: %v", rows)
	}
	nestedSwitch(t, s, web, "switch", "-c", "scratch")
	if name := liveSystemName(t, s, "web"); name != "web system" {
		t.Fatalf("reused branch inherited %q", name)
	}
	editMap(t, s, web, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: "web", Name: "Draft"})
	if response := undoEdits(t, s, edit); response.Code != http.StatusConflict {
		t.Fatalf("old undo accepted: %s", response.Body.String())
	}
}

func TestRepositoryIdentityRootReplacement(t *testing.T) {
	path := newCheckoutRepo(t)
	s := auditOpen(t, path)
	editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "root-map", Name: "Saved map"})
	s.closeDB("ws")
	saved := filepath.Join(t.TempDir(), "old")
	if err := os.Rename(path, saved); err != nil {
		t.Fatal(err)
	}
	runWorktreeGit(t, filepath.Dir(path), "clone", saved, path)
	next := openCheckoutServer(t, s.dataDir, path)
	t.Cleanup(func() { next.closeDB("ws") })
	database := mustDB(t, next)
	if _, _, err := next.sourceControlCheckout(database, "ws", "", true); err == nil {
		t.Fatal("allowed writes to a replaced project")
	}
	assertPortableMapPaused(t, next, path)
	snapshot, err := next.buildCheckouts(database, "ws", 0)
	if err != nil || len(snapshot.RepositoryIssues) != 1 || !snapshot.RepositoryIssues[0].Replaced {
		t.Fatalf("missing warning: %+v %v", snapshot.RepositoryIssues, err)
	}
	postRun(t, next.handleReconnectRepository, "/api/checkouts/reconnect", map[string]any{"workspaceId": "ws", "revision": snapshot.RepositoryIssues[0].Choices[0].Revision}, http.StatusOK)
	settleCheckout(next)
	if liveSystemName(t, next, "root-map") != "Saved map" {
		t.Fatal("lost primary map on reconnect")
	}
}

func TestRepositoryIdentityLiveMove(t *testing.T) {
	s, web := nestedFixture(t)
	original := nestedFile(t, s, "web/shared.go")
	editMap(t, s, web, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: "web", Name: "First edit"})
	moved := filepath.Join(filepath.Dir(web), "store")
	if err := os.Rename(web, moved); err != nil {
		t.Fatal(err)
	}
	response := postBranchJSON(t, s.handleArchitectureEdits, "/api/architecture/edits", map[string]any{
		"workspaceId": "ws", "actor": auditAgent, "cwd": web, "edits": []db.MeaningEdit{{Op: db.MeaningRename, SystemID: "web", Name: "Stale edit"}},
	})
	if response.Code != http.StatusConflict {
		t.Fatalf("stale agent edit: %d %s", response.Code, response.Body.String())
	}
	database := mustDB(t, s)
	waitForWorktreeTest(t, "the live watcher to move the file", func() bool {
		var id string
		err := database.QueryRow("SELECT id FROM files WHERE path=?", filepath.Join(moved, "shared.go")).Scan(&id)
		return err == nil && id == original
	})
	settleCheckout(s)
	if nestedFile(t, s, "store/shared.go") != original || liveSystemName(t, s, "web") != "First edit" {
		t.Fatal("move changed the recorded edit")
	}
	editMap(t, s, moved, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: "web", Name: "Resumed"})
	if liveSystemName(t, s, "web") != "Resumed" {
		t.Fatal("could not resume from the new location")
	}
}

// A map someone was sent opens on their own clone and can be edited at once:
// the sender's checkout is not theirs to review. (The same clone put in place
// of a known checkout still is: TestRepositoryIdentityRootReplacement.)
func TestRepositoryIdentityImportedMapTakesToAnotherClone(t *testing.T) {
	send := func(t *testing.T, s *Server, file string) *Server {
		t.Helper()
		postRun(t, s.handleWorkspaceExport, "/api/workspace-export", map[string]any{"workspaceId": "ws", "path": file, "manifest": map[string]string{"name": "shop"}}, http.StatusOK)
		exported, err := sql.Open("sqlite3", file)
		if err != nil {
			t.Fatal(err)
		}
		defer exported.Close()
		var bindings int
		if err := exported.QueryRow("SELECT count(*) FROM repository_bindings").Scan(&bindings); err != nil || bindings != 0 {
			t.Fatalf("the export names %d local checkouts (%v)", bindings, err)
		}
		eventHub := hub.New()
		next := NewServer(t.TempDir(), eventHub, runtime.NewManager(eventHub))
		postRun(t, next.handleWorkspaceImport, "/api/workspace-import", map[string]any{"path": file}, http.StatusOK)
		next.closeDB("ws")
		return next
	}
	receive := func(t *testing.T, next *Server, from, to string) *Server {
		t.Helper()
		postRun(t, next.handleWorkspaceRelocate, "/api/workspace-relocate", map[string]any{"workspaceId": "ws", "fromPath": from, "toPath": to}, http.StatusOK)
		next.closeDB("ws")
		opened := openCheckoutServer(t, next.dataDir, to)
		t.Cleanup(func() { opened.closeDB("ws") })
		settleCheckout(opened)
		if _, _, err := opened.sourceControlCheckout(mustDB(t, opened), "ws", "", true); err != nil {
			t.Fatalf("the imported map asks for a review: %v", err)
		}
		return opened
	}

	t.Run("a repository", func(t *testing.T) {
		path := newCheckoutRepo(t)
		s := auditOpen(t, path)
		t.Cleanup(func() { s.closeDB("ws") })
		editMap(t, s, "", auditHuman, db.MeaningEdit{Op: db.MeaningCreate, SystemID: "root-map", Name: "Saved map"})
		next := send(t, s, filepath.Join(t.TempDir(), "shop.ambiomap"))
		clone := filepath.Join(t.TempDir(), "clone")
		runWorktreeGit(t, filepath.Dir(path), "clone", path, clone)
		opened := receive(t, next, path, clone)
		if name := liveSystemName(t, opened, "root-map"); name != "Saved map" {
			t.Fatalf("the map arrived as %q", name)
		}
		editMap(t, opened, "", auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: "root-map", Name: "Theirs"})
	})

	t.Run("a folder of repositories", func(t *testing.T) {
		s, web := nestedFixture(t)
		parent := filepath.Dir(web)
		editMap(t, s, web, auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: "web", Name: "Shop"})
		next := send(t, s, filepath.Join(t.TempDir(), "shop.ambiomap"))
		copied := filepath.Join(t.TempDir(), "copy")
		repositories, err := os.ReadDir(parent)
		if err != nil {
			t.Fatal(err)
		}
		for _, repository := range repositories {
			if _, err := os.Stat(filepath.Join(parent, repository.Name(), ".git")); err == nil {
				runWorktreeGit(t, parent, "clone", filepath.Join(parent, repository.Name()), filepath.Join(copied, repository.Name()))
			}
		}
		opened := receive(t, next, parent, copied)
		if name := liveSystemName(t, opened, "web"); name != "Shop" {
			t.Fatalf("the nested map arrived as %q", name)
		}
		editMap(t, opened, filepath.Join(copied, "web"), auditAgent, db.MeaningEdit{Op: db.MeaningRename, SystemID: "web", Name: "Theirs"})
	})
}
