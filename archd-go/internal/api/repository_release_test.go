package api

import (
	"net/http"
	"os"
	"path/filepath"
	"testing"
)

// A repository deleted on purpose, or folded into its parent, must not leave
// the rest of the project paused with no way on.
func TestRepositoryReleaseResumesTheProject(t *testing.T) {
	t.Parallel()
	for name, remove := range map[string]string{"deleted folder": "", "removed .git": ".git"} {
		t.Run(name, func(t *testing.T) {
			s, web := nestedFixture(t)
			parent := filepath.Dir(web)
			s.closeDB("ws")
			if err := os.Rename(filepath.Join(web, remove), filepath.Join(t.TempDir(), "gone")); err != nil {
				t.Fatal(err)
			}
			next := openCheckoutServer(t, s.dataDir, parent)
			t.Cleanup(func() { next.closeDB("ws") })
			settleCheckout(next)
			database := mustDB(t, next)
			snapshot, err := next.buildCheckouts(database, "ws", 0)
			if err != nil || len(snapshot.RepositoryIssues) != 1 || snapshot.RepositoryIssues[0].Release == "" {
				t.Fatalf("no way to continue: %+v %v", snapshot.RepositoryIssues, err)
			}
			if err := os.WriteFile(filepath.Join(parent, "api", "later.go"), []byte("package api\n"), 0644); err != nil {
				t.Fatal(err)
			}
			release := map[string]any{"workspaceId": "ws", "revision": snapshot.RepositoryIssues[0].Release}
			postRun(t, next.handleReconnectRepository, "/api/checkouts/reconnect", release, http.StatusOK)
			waitForWorktreeTest(t, "indexing to resume", func() bool {
				var n int
				err := database.QueryRow("SELECT COUNT(*) FROM files WHERE replace(rel_path,'\\','/')='api/later.go'").Scan(&n)
				return err == nil && n == 1
			})
			settleCheckout(next)
			root, _, err := next.focusedRoot(database, "ws")
			if err != nil || verifyBindings(database, root) != nil {
				t.Fatalf("still paused: %v", err)
			}
			if liveSystemName(t, next, "api") != "api system" || liveSystemName(t, next, "web") != "web system" {
				t.Fatal("the map changed")
			}
			postRun(t, next.handleReconnectRepository, "/api/checkouts/reconnect", release, http.StatusConflict)
		})
	}
}
