//go:build gitreadiness

package api

import (
	"net/http"
	"net/url"
	"os"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
)

// Matching hints only, never an automatic link. The local path case is
// for the disposable remotes on this host. Keep host and repo case rules
// separate and discard userinfo. Unrecognized addresses need review.
func deviceOrigin(dir string) string {
	raw, err := gitworktree.Command(dir, "remote", "get-url", "--all", "origin").Output()
	s := strings.TrimRight(string(raw), "\r\n")
	if err != nil || strings.ContainsAny(s, "\r\n") {
		return ""
	}
	if filepath.IsAbs(s) {
		return "local:" + filepath.Clean(s)
	}
	if host, path, ok := strings.Cut(s, ":"); ok && strings.HasPrefix(host, "git@") {
		s = "ssh://" + host + "/" + path
	}
	u, err := url.Parse(s)
	if err != nil || (u.Scheme != "https" && u.Scheme != "ssh") || u.Hostname() == "" ||
		u.Port() != "" || u.RawQuery != "" || u.Fragment != "" {
		return ""
	}
	repo := strings.TrimSuffix(strings.TrimSuffix(u.EscapedPath(), "/"), ".git")
	if repo == "" || repo == "/" {
		return ""
	}
	return strings.ToLower(u.Hostname()) + repo
}

// A depth boundary can look like an initial commit. Never accept it as
// project evidence. Multiple roots also need an explicit choice.
func deviceRoot(dir, tip string) string {
	shallow, err := gitworktree.Command(dir, "rev-parse", "--is-shallow-repository").Output()
	if err != nil || strings.TrimSpace(string(shallow)) != "false" {
		return ""
	}
	raw, err := gitworktree.Command(dir, "--no-replace-objects", "rev-list", "--max-parents=0", "--max-count=2", tip).Output()
	roots := strings.Fields(string(raw))
	if err != nil || len(roots) != 1 {
		return ""
	}
	return roots[0]
}

func TestGitDevicesPairBehind(t *testing.T) {
	t.Parallel()
	origin := newCheckoutRepo(t)
	left, right := filepath.Join(t.TempDir(), "office"), filepath.Join(t.TempDir(), "home")
	cloneDeviceRepo(t, origin, left)
	cloneDeviceRepo(t, origin, right)
	commitFile(t, left, "new.go", "package sample\n", "ahead before pairing")
	// These addresses are configuration only. All Git objects are local.
	runWorktreeGit(t, left, "remote", "set-url", "origin", "https://user:example@GIT.example.test/Team/Model.git")
	runWorktreeGit(t, right, "remote", "set-url", "origin", "git@git.example.test:Team/Model.git")
	x, y, ok := confirmDevices(t, left, right, "main")
	if !ok || x.origin != "git.example.test/Team/Model" || x.base["main"] == y.base["main"] {
		t.Fatal("expected independent confirmed tips and a credential-free hint")
	}
	a, b := openDevice(t, "office", left), openDevice(t, "home", right)
	a.create("Existing", "api.go")
	a.create("New", "new.go")
	p := a.capture(map[string]deviceBinding{"": x})
	a.close()
	target := map[string]deviceBinding{"": y}
	b.deliver(p, target, map[string]string{"Existing": "history", "New": "history"})
	b.expect(map[string][]string{})
	runWorktreeGit(t, right, "fetch", "--no-tags", left, "main")
	runWorktreeGit(t, right, "remote", "set-url", "origin", "git@git.example.test:Fork/Model.git")
	b.deliver(p, target, map[string]string{"Existing": "lifetime", "New": "lifetime"})
	b.expect(map[string][]string{})
	runWorktreeGit(t, right, "remote", "set-url", "origin", "ssh://git@git.example.test/Team/Model")
	b.deliver(p, target, map[string]string{"New": "file"})
	b.expect(map[string][]string{"Existing": {"api.go"}})
	if runWorktreeGit(t, right, "rev-parse", "HEAD") != y.base["main"] {
		t.Fatal("map delivery changed the older checkout")
	}
	runWorktreeGit(t, left, "reset", "--keep", y.base["main"])
	if x.observe(t).verified {
		t.Fatal("accepted rewind behind this clone's own confirmed tip")
	}
}

func TestGitDevicesUncertainPairing(t *testing.T) {
	t.Parallel()
	origin := newCheckoutRepo(t)
	commitFile(t, origin, "new.go", "package sample\n", "second commit")
	left, right := filepath.Join(t.TempDir(), "desktop"), filepath.Join(t.TempDir(), "laptop")
	cloneDeviceRepo(t, origin, left)
	runWorktreeGit(t, filepath.Dir(right), "clone", "--no-local", "--depth=1", origin, filepath.Base(right))
	check := func(why string, want bool) {
		t.Helper()
		a, b, ok := confirmDevices(t, left, right, "main")
		if ok != want || (!ok && (a.link != "" || b.link != "")) {
			t.Fatalf("%s: paired=%t, want %t", why, ok, want)
		}
	}
	check("same tip but shallow", false)
	runWorktreeGit(t, right, "fetch", "--unshallow")
	check("history restored", true)
	runWorktreeGit(t, right, "remote", "set-url", "--add", "origin", "https://example.test/other")
	check("ambiguous origin", false)
	runWorktreeGit(t, right, "remote", "remove", "origin")
	check("missing origin", false)
	runWorktreeGit(t, right, "remote", "add", "origin", runWorktreeGit(t, left, "remote", "get-url", "origin"))
	runWorktreeGit(t, right, "config", "user.name", "Device Test")
	runWorktreeGit(t, right, "config", "user.email", "device@example.test")
	commitFile(t, right, "local.go", "package sample\n", "laptop")
	commitFile(t, left, "office.go", "package sample\n", "desktop")
	runWorktreeGit(t, right, "fetch", left, "main")
	check("divergent tips with the same origin and root", false)
	runWorktreeGit(t, right, "switch", "--orphan", "independent")
	commitFile(t, right, "other.go", "package sample\n", "unrelated history")
	runWorktreeGit(t, right, "switch", "main")
	runWorktreeGit(t, right, "merge", "--allow-unrelated-histories", "--no-edit", "independent")
	if deviceRoot(right, "HEAD") != "" {
		t.Fatal("inferred a unique root from merged unrelated histories")
	}
}

// Reconnecting the local map is a different decision from trusting the
// replacement with a previously confirmed device pairing.
func TestGitDevicesReplacementAfterReconnect(t *testing.T) {
	t.Parallel()
	origin := newCheckoutRepo(t)
	a, b, left, right := devicePair(t, origin)
	a.create("API", "api.go")
	p := a.capture(left)
	a.close()
	b.close()
	if err := os.Rename(b.project, filepath.Join(t.TempDir(), "old")); err != nil {
		t.Fatal(err)
	}
	cloneDeviceRepo(t, origin, b.project)
	b.server = openIndexedProject(t, b.home, b.id, b.project, b.project)
	database, err := b.server.dbFor(b.id)
	if err != nil {
		t.Fatal(err)
	}
	waitForWorktreeTest(t, "replacement checkout review", func() bool {
		return !b.server.workspaceSyncing(database, b.id)
	})
	view, err := b.server.buildCheckouts(database, b.id, 0)
	if err != nil || len(view.RepositoryIssues) != 1 || len(view.RepositoryIssues[0].Choices) != 1 {
		t.Fatalf("expected a checkout replacement to review: %+v %v", view.RepositoryIssues, err)
	}
	postRun(t, b.server.handleReconnectRepository, "/api/checkouts/reconnect", map[string]any{
		"workspaceId": b.id, "revision": view.RepositoryIssues[0].Choices[0].Revision,
	}, http.StatusOK)
	waitForWorktreeTest(t, "reconnected map", func() bool {
		return b.request("export", nil).Code == http.StatusOK
	})
	b.close()
	b.open()
	before := b.journal()
	b.deliver(p, right, map[string]string{"API": "repository"})
	b.expect(map[string][]string{})
	if b.journal() != before {
		t.Fatal("stale pairing wrote to the new checkout")
	}
	x, y, ok := confirmDevices(t, a.project, b.project, "main")
	if !ok || y.link == right[""].link {
		t.Fatal("expected a fresh pairing for the replacement")
	}
	a.open()
	fresh := map[string]deviceBinding{"": y}
	b.deliver(p, fresh, map[string]string{"API": "repository"})
	b.deliver(a.capture(map[string]deviceBinding{"": x}), fresh, map[string]string{})
	b.expect(map[string][]string{"API": {"api.go"}})
}

// Deliberately swap the folder names. Both repositories have byte-identical
// files and the same branch names. A path-based match would look plausible.
func TestGitDevicesDifferentLayouts(t *testing.T) {
	t.Parallel()
	desktop, laptop := t.TempDir(), t.TempDir()
	left, right := map[string]deviceBinding{}, map[string]deviceBinding{}
	for _, pair := range []struct{ local, remote string }{{"api", "web"}, {"web", "api"}} {
		origin := newCheckoutRepo(t)
		commitFile(t, origin, "common.go", "package sample\n", "common")
		runWorktreeGit(t, origin, "switch", "-c", "topic")
		commitFile(t, origin, "focus.go", "package sample\nfunc Focus() {}\n", "topic")
		runWorktreeGit(t, origin, "switch", "main")
		from, to := filepath.Join(desktop, pair.local), filepath.Join(laptop, pair.remote)
		for _, dir := range []string{from, to} {
			cloneDeviceRepo(t, origin, dir)
			runWorktreeGit(t, dir, "branch", "--track", "topic", "origin/topic")
		}
		var ok bool
		left[pair.local], right[pair.remote], ok = confirmDevices(t, from, to, "main", "topic")
		if !ok {
			t.Fatal("could not confirm", pair.local)
		}
	}
	a, b := openDevice(t, "office", desktop), openDevice(t, "ws", laptop)
	a.create("Shared", "api/common.go", "web/common.go")
	a.create("Backend", "api/api.go")
	base := a.capture(left)
	a.close()
	// A missing link holds an entire shared system, but its sibling can arrive.
	b.deliver(base, map[string]deviceBinding{"web": right["web"]}, map[string]string{"Shared": "repository"})
	b.expect(map[string][]string{"Backend": {"web/api.go"}})
	b.deliver(base, right, map[string]string{})
	b.expect(map[string][]string{"Backend": {"web/api.go"}, "Shared": {"api/common.go", "web/common.go"}})

	fileID := func(path string) string {
		t.Helper()
		f, err := db.FindFileByIDOrPath(b.database, b.id, path)
		if err != nil || f == nil || filepath.ToSlash(f.RelPath) != path {
			t.Fatalf("missing %s: %v", path, err)
		}
		return f.ID
	}
	original := fileID("web/api.go")
	edit := editMap(t, b.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningRename, SystemID: "Backend", Name: "Service"})
	b.close()
	const moved = "Apps/Server Ω"
	if err := os.Mkdir(filepath.Join(laptop, "Apps"), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.Rename(filepath.Join(laptop, "web"), filepath.Join(laptop, moved)); err != nil {
		t.Fatal(err)
	}
	b.open()
	if fileID(moved+"/api.go") != original {
		t.Fatal("verified move changed the laptop file ID")
	}
	if out := undoEdits(t, b.server, edit); out.Code != http.StatusOK {
		t.Fatal(out.Body.String())
	}
	// No new pairing or manual rewrite of the old delivery after the move.
	before := b.journal()
	b.deliver(base, right, map[string]string{})
	if b.journal() != before {
		t.Fatal("replay after move wrote journal entries")
	}
	shared := []string{moved + "/common.go", "api/common.go"}
	b.expect(map[string][]string{"Backend": {moved + "/api.go"}, "Shared": shared})
	b.close()

	// Each machine opens a different topic offline and maps the same bytes.
	switchTo := func(d *mapDevice, folder, branch string) {
		d.close()
		runWorktreeGit(t, filepath.Join(d.project, folder), "switch", branch)
		d.open()
	}
	switchTo(a, "api", "topic")
	switchTo(b, "api", "topic")
	a.create("Calculations", "api/focus.go")
	b.create("Dashboard", "api/focus.go")
	p, q := a.capture(left), b.capture(right)
	b.deliver(p, right, map[string]string{"Calculations": "branch", "Backend": "branch", "Shared": "branch"})
	a.deliver(q, left, map[string]string{"Dashboard": "branch", "Backend": "branch", "Shared": "branch"})
	switchTo(a, "web", "topic")
	switchTo(b, moved, "topic")
	b.deliver(p, right, map[string]string{"Shared": "branch"})
	a.deliver(q, left, map[string]string{"Backend": "branch", "Shared": "branch"})
	a.expect(map[string][]string{"Backend": {"api/api.go"}, "Shared": {"api/common.go", "web/common.go"}, "Calculations": {"api/focus.go"}, "Dashboard": {"web/focus.go"}})
	b.expect(map[string][]string{"Backend": {moved + "/api.go"}, "Shared": shared, "Calculations": {moved + "/focus.go"}, "Dashboard": {"api/focus.go"}})
	// Compare stable system IDs, metadata and every assignment independently
	// of the local sort order of files inside a shared system.
	canonical := func(p deviceDelivery) db.PortableMap {
		for _, sys := range p.doc.Systems {
			slices.Sort(sys.Files)
		}
		return p.doc
	}
	if !reflect.DeepEqual(canonical(a.capture(left)), canonical(b.capture(right))) {
		t.Fatal("paired maps differ after translating both layouts")
	}
	switchTo(b, moved, "main")
	b.expect(map[string][]string{"Backend": {moved + "/api.go"}, "Shared": shared, "Dashboard": {"api/focus.go"}})
}
