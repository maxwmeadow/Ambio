//go:build gitreadiness

package api

import (
	"encoding/json"
	"fmt"
	"math/rand"
	"net/http"
	"os"
	"path/filepath"
	"reflect"
	"strconv"
	"strings"
	"testing"
	"time"

	"ambio.local/archd/internal/db"
)

// This is an independent model of two checkouts on one Floor. Each feature
// owns one system. A shared system belongs to the project regardless of
// which combination of branches is open. No expected state comes from SQLite.
type stressRepo struct {
	folder, dir, branch string
	main, feature       string
}

func (r *stressRepo) tip() *string {
	if r.branch == "feature" {
		return &r.feature
	}
	return &r.main
}

func (r *stressRepo) check(t *testing.T) {
	t.Helper()
	state := runWorktreeGit(t, r.dir, "status", "--porcelain=v2", "--branch", "--untracked-files=all")
	if want := "# branch.oid " + *r.tip() + "\n# branch.head " + r.branch; state != want {
		t.Fatalf("%s checkout or worktree changed: %q, want %q", r.folder, state, want)
	}
	refs := runWorktreeGit(t, r.dir, "for-each-ref", "--sort=refname", "--format=%(refname:short)=%(objectname)", "refs/heads")
	want := "main=" + r.main
	if r.feature != "" {
		want = "feature=" + r.feature + "\n" + want
	}
	if refs != want {
		t.Fatalf("%s refs: %s, want %s", r.folder, refs, want)
	}
}

func stressSetting(t *testing.T, key string, fallback, limit int64) int64 {
	t.Helper()
	raw := os.Getenv(key)
	if raw == "" {
		return fallback
	}
	n, err := strconv.ParseInt(raw, 10, 64)
	if err != nil || n < 1 || n > limit {
		t.Fatalf("%s must be between 1 and %d", key, limit)
	}
	return n
}

func TestGitStress(t *testing.T) {
	seed := stressSetting(t, "AMBIO_GIT_SEED", 913, 1<<63-1)
	steps := int(stressSetting(t, "AMBIO_GIT_STEPS", 200, 500))
	t.Logf("Replay with AMBIO_GIT_SEED=%d AMBIO_GIT_STEPS=%d", seed, steps)
	rng := rand.New(rand.NewSource(seed))
	project := t.TempDir()
	repos := []stressRepo{{folder: "api"}, {folder: "web"}}
	for i := range repos {
		r := &repos[i]
		r.dir = filepath.Join(project, r.folder)
		r.branch = "main"
		writeRepoFile(t, r.dir, "shared.go", "package sample\n")
		runWorktreeGit(t, r.dir, "init", "-b", "main")
		runWorktreeGit(t, r.dir, "config", "user.name", "Ambio Test")
		runWorktreeGit(t, r.dir, "config", "user.email", "ambio@example.test")
		runWorktreeGit(t, r.dir, "config", "commit.gpgsign", "false")
		runWorktreeGit(t, r.dir, "add", "shared.go")
		commitFile(t, r.dir, "counter.go", "package sample\n", "base")
		r.main = runWorktreeGit(t, r.dir, "rev-parse", "HEAD")
	}
	d := openDevice(t, "ws", project)
	d.create("shared", "api/shared.go", "web/shared.go")
	names := map[string]string{"shared": "shared", "api": "api", "web": "web"}
	// The export guard can legitimately be closed while watchers catch
	// up. Only retry a busy checkout. Never retry a mismatched map.
	check := func() {
		t.Helper()
		for i := range repos {
			repos[i].check(t)
		}
		want := map[string]db.PortableSystem{"shared": {ID: "shared", Name: names["shared"], Files: []string{"api/shared.go", "web/shared.go"}}}
		for _, r := range repos {
			if r.branch == "feature" {
				want[r.folder] = db.PortableSystem{ID: r.folder, Name: names[r.folder], Files: []string{r.folder + "/focus.go"}}
			}
		}
		var doc db.PortableMap
		waitForWorktreeWithin(t, 30*time.Second, "indexed branch combination", func() bool {
			out := d.request("export", nil)
			if out.Code == http.StatusConflict {
				return false
			}
			if out.Code != http.StatusOK || json.Unmarshal(out.Body.Bytes(), &doc) != nil {
				t.Fatalf("export: %s", out.Body.String())
			}
			return true
		})
		got := map[string]db.PortableSystem{}
		for _, system := range doc.Systems {
			got[system.ID] = system
		}
		if len(doc.Systems) != len(want) || !reflect.DeepEqual(got, want) {
			t.Logf("branch state: %v", branchQuery(t, d.server, "", "SELECT state_json FROM nested_branch_maps"))
			t.Fatalf("map: %+v, want %+v", got, want)
		}
	}
	toggle := func(r *stressRepo, offline bool) {
		t.Helper()
		next := "feature"
		if r.branch == "feature" {
			next = "main"
		}
		create := next == "feature" && r.feature == ""
		if offline || create {
			d.close()
			if create {
				runWorktreeGit(t, r.dir, "switch", "-c", next)
				commitFile(t, r.dir, "focus.go", "package sample\nfunc Focus() {}\n", "feature")
				r.feature = runWorktreeGit(t, r.dir, "rev-parse", "HEAD")
			} else {
				runWorktreeGit(t, r.dir, "switch", next)
			}
			d.open()
		} else {
			postRun(t, d.server.handleSwitchBranch, "/api/checkouts/switch", map[string]any{
				"workspaceId": d.id, "repository": r.folder, "branch": next,
				"expected": map[string]string{"branch": r.branch, "commit": *r.tip()},
			}, http.StatusOK)
		}
		r.branch = next
		if create {
			d.create(r.folder, r.folder+"/focus.go")
		}
	}
	check()
	// Shuffle a balanced set so even short replays exercise every action.
	actions := []string{"switch", "switch", "offline", "rename", "undo", "commit", "restart", "rename", "switch", "commit"}
	for step := 0; step < steps; step++ {
		if step%len(actions) == 0 {
			rng.Shuffle(len(actions), func(i, j int) { actions[i], actions[j] = actions[j], actions[i] })
		}
		action := actions[step%len(actions)]
		r := &repos[rng.Intn(len(repos))]
		t.Logf("seed=%d step=%d action=%s repo=%s branch=%s", seed, step+1, action, r.folder, r.branch)
		switch action {
		case "switch", "offline":
			toggle(r, action == "offline")
		case "restart":
			d.close()
			d.open()
		case "rename", "undo":
			id := "shared"
			if r.branch == "feature" {
				id = r.folder
			}
			before := names[id]
			names[id] = fmt.Sprintf("%s-%d", id, step)
			result := editMap(t, d.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: id, Name: names[id]})
			if action == "undo" {
				check()
				if out := undoEdits(t, d.server, result); out.Code != http.StatusOK {
					t.Fatal(out.Body.String())
				}
				names[id] = before
			}
		case "commit":
			writeCheckoutFile(t, r.dir, "counter.go", fmt.Sprintf("package sample\nconst Count = %d\n", step+1))
			postRun(t, d.server.handleCommit, "/api/checkouts/commit", map[string]any{
				"workspaceId": d.id, "repository": r.folder, "all": true, "message": "update counter", "revision": reviewedRevision(t, d.server, r.folder),
			}, http.StatusOK)
			fields := strings.Fields(runWorktreeGit(t, r.dir, "log", "-1", "--format=%H %P", "--name-only"))
			if len(fields) != 3 || fields[1] != *r.tip() || fields[2] != "counter.go" {
				t.Fatalf("unexpected commit: %v", fields)
			}
			*r.tip() = fields[0]
		}
		check()
	}
	// Visit both layers of each repository, including any edits hidden at
	// the end of the random sequence. Reopen every combination from disk.
	for _, i := range []int{0, 1, 0, 1} {
		toggle(&repos[i], true)
		check()
	}
}
