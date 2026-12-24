//go:build gitreadiness

package api

import (
	"path/filepath"
	"reflect"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
)

func TestGitDevicesIndependentEdits(t *testing.T) {
	t.Parallel()
	origin := newCheckoutRepo(t)
	commitFile(t, origin, "ui.go", "package sample\nfunc Show() {}\n", "add UI")
	a, b, left, right := devicePair(t, origin)
	a.create("API", "api.go")
	b.create("UI", "ui.go")
	outgoing, reply := a.capture(left), b.capture(right)
	a.close()
	b.deliver(outgoing, right, map[string]string{})
	b.close()
	b.open()
	before := b.journal()
	b.deliver(outgoing, right, map[string]string{})
	if b.journal() != before {
		t.Fatal("duplicate delivery after restart wrote journal entries")
	}
	a.open()
	a.deliver(reply, left, map[string]string{})
	want := map[string][]string{"API": {"api.go"}, "UI": {"ui.go"}}
	a.expect(want)
	b.expect(want)
	if !reflect.DeepEqual(a.snapshot(), b.snapshot()) {
		t.Fatal("different map documents after exchange")
	}

	a.edit(db.MeaningEdit{Op: db.MeaningRename, SystemID: "API", Name: "Server"})
	b.edit(db.MeaningEdit{Op: db.MeaningRename, SystemID: "API", Name: "Backend"})
	b.deliver(a.capture(left), right, map[string]string{"API": "review", "UI": "review"})
	b.expect(map[string][]string{"Backend": {"api.go"}, "UI": {"ui.go"}})
	a.expect(map[string][]string{"Server": {"api.go"}, "UI": {"ui.go"}})
}

func TestGitDevicesFiveCommitsBehind(t *testing.T) {
	t.Parallel()
	origin := newCheckoutRepo(t)
	commitFile(t, origin, "local.go", "package sample\nfunc Original() {}\n", "local base")
	commitFile(t, origin, "changed.go", "package sample\nfunc Old() {}\n", "changing base")
	a, b, left, right := devicePair(t, origin)
	a.close()
	b.close()
	commitFile(t, a.project, "added.go", "package sample\nfunc Added() {}\n", "new")
	commitFile(t, a.project, "changed.go", "package sample\nfunc Replacement() {}\n", "replace")
	for _, name := range []string{"one", "two", "three"} {
		commitFile(t, a.project, name+".go", "package sample\n", name)
	}
	writeCheckoutFile(t, a.project, "scratch.go", "package sample\nfunc Uncommitted() {}\n")
	a.open()
	a.create("Stable", "api.go")
	a.create("New", "added.go")
	a.create("Changed", "changed.go")
	a.create("Local", "local.go")
	a.create("Scratch", "scratch.go")
	packet := a.capture(left)
	a.close()
	// Same relative path on both machines does not prove identity.
	writeCheckoutFile(t, b.project, "scratch.go", "package sample\nfunc Unrelated() {}\n")
	writeCheckoutFile(t, b.project, "local.go", "package sample\nfunc Staged() {}\n")
	runWorktreeGit(t, b.project, "add", "local.go")
	b.open()
	before := runWorktreeGit(t, b.project, "write-tree")
	tip := runWorktreeGit(t, b.project, "rev-parse", "HEAD")
	// The receiving clone cannot verify ancestry until someone fetches.
	b.deliver(packet, right, map[string]string{"Stable": "history", "Changed": "history", "New": "history", "Local": "history", "Scratch": "history"})
	b.expect(map[string][]string{})
	runWorktreeGit(t, b.project, "fetch", "--no-tags", a.project, "main")
	sourceTip := packet.repos[left[""].link].head.Commit
	if n := gitworktree.CountCommits(b.project, tip, sourceTip); n != 5 {
		t.Fatalf("gap %d", n)
	}
	b.deliver(packet, right, map[string]string{"Changed": "file", "New": "file", "Local": "local", "Scratch": "source"})
	b.expect(map[string][]string{"Stable": {"api.go"}})
	if runWorktreeGit(t, b.project, "write-tree") != before || runWorktreeGit(t, b.project, "rev-parse", "HEAD") != tip {
		t.Fatal("map delivery moved the checkout or staged files")
	}
	b.close()
	runWorktreeGit(t, b.project, "stash", "push", "-u")
	runWorktreeGit(t, b.project, "merge", "--ff-only", sourceTip)
	b.open()
	b.deliver(packet, right, map[string]string{"Scratch": "source"})
	b.expect(map[string][]string{"Stable": {"api.go"}, "New": {"added.go"}, "Changed": {"changed.go"}, "Local": {"local.go"}})
}

func TestGitDevicesExactRenameAndCopies(t *testing.T) {
	t.Parallel()
	origin := newCheckoutRepo(t)
	commitFile(t, origin, "ambiguous.go", "package demo\nfunc Duplicate() {}\n", "original")
	commitFile(t, origin, "reused.go", "package demo\nfunc Reused() {}\n", "original name")
	a, b, left, right := devicePair(t, origin)
	a.create("API", "api.go")
	a.create("Duplicate", "ambiguous.go")
	a.create("Reused", "reused.go")
	packet := a.capture(left)
	a.close()
	b.close()
	runWorktreeGit(t, b.project, "mv", "api.go", "moved.go")
	runWorktreeGit(t, b.project, "mv", "ambiguous.go", "copy1.go")
	writeCheckoutFile(t, b.project, "copy2.go", "package demo\nfunc Duplicate() {}\n")
	runWorktreeGit(t, b.project, "mv", "reused.go", "previous.go")
	writeCheckoutFile(t, b.project, "reused.go", "package demo\nfunc Another() {}\n")
	runWorktreeGit(t, b.project, "add", "-A")
	runWorktreeGit(t, b.project, "commit", "-m", "rename, duplicate and reuse")
	b.open()
	b.deliver(packet, right, map[string]string{"Duplicate": "file", "Reused": "file"})
	b.expect(map[string][]string{"API": {"moved.go"}})
}

func TestGitDevicesDivergenceAndRewrittenHistory(t *testing.T) {
	t.Parallel()
	a, b, left, right := devicePair(t, newCheckoutRepo(t))
	a.close()
	b.close()
	commitFile(t, a.project, "other.go", "package sample\n", "desktop work")
	commitFile(t, b.project, "mine.go", "package sample\n", "laptop work")
	a.open()
	a.create("API", "api.go")
	packet := a.capture(left)
	a.close()
	runWorktreeGit(t, b.project, "fetch", a.project, "main")
	b.open()
	b.create("Local", "mine.go")
	b.deliver(packet, right, map[string]string{"API": "history"})
	b.expect(map[string][]string{"Local": {"mine.go"}})
	b.close()
	// Rewrite the source commit by rebasing it onto the laptop's work.
	// The old delivery must not silently attach to the rewritten history.
	runWorktreeGit(t, a.project, "fetch", b.project, "main")
	runWorktreeGit(t, a.project, "rebase", "FETCH_HEAD")
	runWorktreeGit(t, b.project, "fetch", a.project, "main")
	runWorktreeGit(t, b.project, "merge", "--ff-only", "FETCH_HEAD")
	b.open()
	b.deliver(packet, right, map[string]string{"API": "history"})
	b.expect(map[string][]string{"Local": {"mine.go"}})
}

func TestGitDevicesThreePillars(t *testing.T) {
	t.Parallel()
	const backend, frontend = "AutoFInModel", "AutoFInModelFrontEnd"
	const calc, dash = "feature/calculations", "feature/dashboard"
	desktop, laptop := t.TempDir(), t.TempDir()
	left, right := map[string]deviceBinding{}, map[string]deviceBinding{}
	for _, pair := range []struct{ folder, branch, path string }{{backend, calc, "calculate.go"}, {frontend, dash, "dashboard.go"}} {
		origin := newCheckoutRepo(t)
		runWorktreeGit(t, origin, "branch", "-m", "feature", "other")
		commitFile(t, origin, "common.go", "package sample\nfunc Shared() {}\n", "shared")
		runWorktreeGit(t, origin, "switch", "-c", pair.branch)
		commitFile(t, origin, pair.path, "package sample\nfunc Feature() {}\n", "branch file")
		runWorktreeGit(t, origin, "switch", "main")
		for _, parent := range []string{desktop, laptop} {
			dir := filepath.Join(parent, pair.folder)
			cloneDeviceRepo(t, origin, dir)
			runWorktreeGit(t, dir, "branch", "--track", pair.branch, "origin/"+pair.branch)
		}
		var ok bool
		left[pair.folder], right[pair.folder], ok = confirmDevices(t, filepath.Join(desktop, pair.folder), filepath.Join(laptop, pair.folder), "main", pair.branch)
		if !ok {
			t.Fatal("missing link for " + pair.folder)
		}
	}
	a, b := openDevice(t, "office", desktop), openDevice(t, "home", laptop)
	shared := []string{backend + "/common.go", frontend + "/common.go"}
	a.create("Shared", shared...)
	b.deliver(a.capture(left), right, map[string]string{})
	b.expect(map[string][]string{"Shared": shared})
	// Both start offline and switch one repository, independently.
	switchRepo := func(d *mapDevice, folder, branch string) {
		t.Helper()
		d.close()
		runWorktreeGit(t, filepath.Join(d.project, folder), "switch", branch)
		d.open()
	}
	switchRepo(a, backend, calc)
	switchRepo(b, frontend, dash)
	a.create("Calculations", backend+"/calculate.go")
	b.create("Dashboard", frontend+"/dashboard.go")
	// The api.go files exist on every branch. Matching bytes do not
	// authorize a decision on a different branch or repository.
	a.create("Website", frontend+"/api.go")
	b.create("Service", backend+"/api.go")
	p, q := a.capture(left), b.capture(right)
	b.deliver(p, right, map[string]string{"Calculations": "branch", "Website": "branch", "Shared": "branch"})
	a.deliver(q, left, map[string]string{"Dashboard": "branch", "Service": "branch", "Shared": "branch"})
	b.expect(map[string][]string{"Shared": shared, "Service": {backend + "/api.go"}, "Dashboard": {frontend + "/dashboard.go"}})
	a.expect(map[string][]string{"Shared": shared, "Website": {frontend + "/api.go"}, "Calculations": {backend + "/calculate.go"}})

	switchRepo(b, backend, calc)
	b.deliver(p, right, map[string]string{"Website": "branch", "Shared": "branch"})
	switchRepo(a, frontend, dash)
	a.deliver(q, left, map[string]string{"Service": "branch", "Shared": "branch"})
	// Branches inherit main. The two feature decisions have arrived, but
	// each side still has a different parent map. Exchange the original
	// main decisions on main, never as overrides on the feature branch.
	a.expect(map[string][]string{"Shared": shared, "Website": {frontend + "/api.go"}, "Calculations": {backend + "/calculate.go"}, "Dashboard": {frontend + "/dashboard.go"}})
	b.expect(map[string][]string{"Shared": shared, "Service": {backend + "/api.go"}, "Calculations": {backend + "/calculate.go"}, "Dashboard": {frontend + "/dashboard.go"}})
	switchRepo(a, backend, "main")
	a.deliver(q, left, map[string]string{})
	switchRepo(b, frontend, "main")
	b.deliver(p, right, map[string]string{})
	switchRepo(a, backend, calc)
	switchRepo(b, frontend, dash)
	both := map[string][]string{"Shared": shared, "Calculations": {backend + "/calculate.go"}, "Dashboard": {frontend + "/dashboard.go"}, "Service": {backend + "/api.go"}, "Website": {frontend + "/api.go"}}
	a.expect(both)
	b.expect(both)
	if !reflect.DeepEqual(a.snapshot(), b.snapshot()) {
		t.Fatal("different maps at the same branch combination")
	}
	switchRepo(b, backend, "main")
	b.expect(map[string][]string{"Shared": shared, "Service": {backend + "/api.go"}, "Website": {frontend + "/api.go"}, "Dashboard": {frontend + "/dashboard.go"}})
	switchRepo(b, backend, calc)
	b.expect(both)
}

func TestGitDevicesRecreatedBranch(t *testing.T) {
	t.Parallel()
	a, b, left, right := devicePair(t, newCheckoutRepo(t))
	a.create("API", "api.go")
	packet := a.capture(left)
	a.close()
	b.close()
	// Keep the name, commit, path and every byte identical. Only the
	// creation record proves this is a different local branch lifetime.
	runWorktreeGit(t, b.project, "switch", "--detach")
	runWorktreeGit(t, b.project, "branch", "-D", "main")
	runWorktreeGit(t, b.project, "switch", "-c", "main")
	b.open()
	if runWorktreeGit(t, b.project, "rev-parse", "HEAD") != packet.repos[left[""].link].head.Commit {
		t.Fatal("tip changed")
	}
	b.deliver(packet, right, map[string]string{"API": "lifetime"})
	b.expect(map[string][]string{})
}

func TestGitDevicesForkAndSubfolder(t *testing.T) {
	t.Parallel()
	origin := newCheckoutRepo(t)
	for _, part := range []string{"a", "b"} {
		writeRepoFile(t, origin, part+"/shared.go", "package demo\n")
	}
	runWorktreeGit(t, origin, "add", "a", "b")
	runWorktreeGit(t, origin, "commit", "-m", "packages")
	a, b, left, _ := devicePair(t, origin)
	a.create("API", "api.go")
	packet := a.capture(left)
	fork := filepath.Join(t.TempDir(), "fork")
	cloneDeviceRepo(t, origin, fork)
	other := filepath.Join(t.TempDir(), "checkout")
	cloneDeviceRepo(t, fork, other)
	if runWorktreeGit(t, other, "rev-parse", "HEAD") != packet.repos[left[""].link].head.Commit {
		t.Fatal("fixture history differs")
	}
	if _, _, ok := confirmDevices(t, a.project, other, "main"); ok {
		t.Fatal("independent fork linked by identical history")
	}
	if _, _, ok := confirmDevices(t, filepath.Join(a.project, "a"), filepath.Join(b.project, "b"), "main"); ok {
		t.Fatal("different packages linked")
	}
	if _, _, ok := confirmDevices(t, filepath.Join(a.project, "a"), filepath.Join(b.project, "a"), "main"); !ok {
		t.Fatal("same package in two clones refused")
	}
	// A separate pairing at the same origin still has a different identity.
	_, separate, ok := confirmDevices(t, a.project, b.project, "main")
	if !ok {
		t.Fatal("second pair")
	}
	b.deliver(packet, map[string]deviceBinding{"": separate}, map[string]string{"API": "repository"})
	b.expect(map[string][]string{})
}

func TestGitDevicesForcedRewind(t *testing.T) {
	t.Parallel()
	origin := newCheckoutRepo(t)
	commitFile(t, origin, "second.go", "package sample\n", "tip at pairing")
	a, b, left, right := devicePair(t, origin)
	a.create("API", "api.go")
	packet := a.capture(left)
	a.close()
	b.close()
	// Simulate a remote rewind without pushing anywhere. The receiver
	// still has the old objects and would look merely one commit behind.
	runWorktreeGit(t, origin, "reset", "--keep", "HEAD^")
	runWorktreeGit(t, b.project, "fetch", "origin")
	runWorktreeGit(t, b.project, "reset", "--keep", "origin/main")
	if !gitworktree.IsAncestor(b.project, "HEAD", packet.repos[left[""].link].head.Commit) {
		t.Fatal("fixture must retain the old history")
	}
	b.open()
	b.deliver(packet, right, map[string]string{"API": "lifetime"})
	b.expect(map[string][]string{})
}

func TestGitDevicesHiddenEdits(t *testing.T) {
	t.Parallel()
	origin := newCheckoutRepo(t)
	commitFile(t, origin, "local.go", "package sample\nfunc Here() {}\n", "local")
	a, b, left, right := devicePair(t, origin)
	for d, name := range map[*mapDevice]string{a: "api.go", b: "local.go"} {
		d.close()
		runWorktreeGit(t, d.project, "update-index", "--assume-unchanged", name)
		writeCheckoutFile(t, d.project, name, "package sample\nfunc Private() {}\n")
		if got := runWorktreeGit(t, d.project, "status", "--porcelain"); got != "" {
			t.Fatalf("expected a clean status, got %s", got)
		}
		d.open()
	}
	a.create("API", "api.go")
	a.create("Local", "local.go")
	b.deliver(a.capture(left), right, map[string]string{"API": "source", "Local": "local"})
	b.expect(map[string][]string{})
}
