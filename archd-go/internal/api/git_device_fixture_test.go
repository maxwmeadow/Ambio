//go:build gitreadiness

package api

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"net/http/httptest"
	"path/filepath"
	"reflect"
	"slices"
	"strings"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/gitworktree"
	"github.com/google/uuid"
)

// Two local daemon instances with independent registries, indexes, workspace
// IDs and journals. Only portable JSON crosses the map API. Git objects come
// from a separate clone/fetch in the fixture, never from a peer's database.
type mapDevice struct {
	t                 *testing.T
	id, project, home string
	server            *Server
	database          *sql.DB
}

func cloneDeviceRepo(t *testing.T, origin, folder string) {
	t.Helper()
	runWorktreeGit(t, filepath.Dir(folder), "clone", "--no-local", origin, filepath.Base(folder))
	runWorktreeGit(t, folder, "config", "user.name", "Device Test")
	runWorktreeGit(t, folder, "config", "user.email", "device@example.test")
}

func openDevice(t *testing.T, id, project string) *mapDevice {
	t.Helper()
	d := &mapDevice{t: t, id: id, project: project, home: t.TempDir()}
	t.Cleanup(d.close)
	d.open()
	return d
}

func (d *mapDevice) close() {
	if d.server != nil {
		d.server.closeDB(d.id)
		d.server, d.database = nil, nil
	}
}

func (d *mapDevice) open() {
	d.t.Helper()
	d.server = openIndexedProject(d.t, d.home, d.id, d.project, d.project)
	var err error
	d.database, err = d.server.dbFor(d.id)
	if err != nil {
		d.t.Fatal(err)
	}
	var last *httptest.ResponseRecorder
	defer func() {
		if d.t.Failed() && last != nil {
			d.t.Logf("%s last export: %d %s", d.id, last.Code, last.Body)
		}
	}()
	waitForWorktreeTest(d.t, d.id+" branch and index ready", func() bool {
		last = d.request("export", nil)
		return last.Code == http.StatusOK
	})
}

func (d *mapDevice) request(op string, doc *db.PortableMap) *httptest.ResponseRecorder {
	d.t.Helper()
	return postBranchJSON(d.t, d.server.handlePortableMap, "/api/architecture/map", map[string]any{
		"op": op, "rootPath": d.project, "workspaceId": d.id, "map": doc, "actor": auditHuman,
	})
}

func (d *mapDevice) snapshot() db.PortableMap {
	d.t.Helper()
	out := d.request("export", nil)
	var doc db.PortableMap
	if out.Code != http.StatusOK || json.Unmarshal(out.Body.Bytes(), &doc) != nil {
		d.t.Fatalf("%s export: %d %s", d.id, out.Code, out.Body)
	}
	return doc
}

func (d *mapDevice) edit(edit db.MeaningEdit) {
	d.t.Helper()
	out := postBranchJSON(d.t, d.server.handleArchitectureEdits, "/api/architecture/edits", map[string]any{
		"workspaceId": d.id, "actor": auditHuman, "edits": []db.MeaningEdit{edit},
	})
	if out.Code != http.StatusOK {
		d.t.Fatalf("%s edit: %s", d.id, out.Body)
	}
}

func (d *mapDevice) create(id string, paths ...string) {
	d.t.Helper()
	edit := db.MeaningEdit{Op: db.MeaningCreate, SystemID: id, Name: id}
	for _, path := range paths {
		file, err := db.FindFileByIDOrPath(d.database, d.id, path)
		if err != nil || file == nil || filepath.ToSlash(file.RelPath) != path {
			d.t.Fatalf("%s missing exact file %s: %v", d.id, path, err)
		}
		edit.FileIDs = append(edit.FileIDs, file.ID)
	}
	d.edit(edit)
}

func (d *mapDevice) journal() int {
	events, err := db.GetStructuralEvents(d.database, d.id, 0)
	if err != nil {
		d.t.Fatal(err)
	}
	return len(events)
}

// Assert the entire visible map, including absence of phantom systems.
func (d *mapDevice) expect(want map[string][]string) {
	d.t.Helper()
	got := map[string][]string{}
	for _, sys := range d.snapshot().Systems {
		got[sys.Name] = sys.Files
	}
	if !reflect.DeepEqual(got, want) {
		d.t.Fatalf("%s map: %v, want %v", d.id, got, want)
	}
}

// The test operator confirms each pair once, with related tips. A matching
// URL alone never links projects. Keep each clone's origin evidence local.
type deviceBinding struct {
	dir, origin, prefix, checkout string
	branches                      map[string]string
	base                          map[string]string
	link                          string
}

func observeDevice(t *testing.T, dir string, branches ...string) deviceBinding {
	t.Helper()
	c, err := gitworktree.Locate(dir)
	if err != nil {
		t.Fatal(err)
	}
	id, err := gitworktree.LocalCheckoutID(dir)
	if err != nil {
		t.Fatal(err)
	}
	b := deviceBinding{dir: dir, origin: deviceOrigin(dir), prefix: c.Prefix, checkout: id, branches: map[string]string{}, base: map[string]string{}}
	for _, name := range branches {
		b.branches[name] = c.ReadBranchOrigin(name).ID
	}
	return b
}

func confirmDevices(t *testing.T, left, right string, branches ...string) (deviceBinding, deviceBinding, bool) {
	t.Helper()
	a, b := observeDevice(t, left, branches...), observeDevice(t, right, branches...)
	if a.origin == "" || a.origin != b.origin || a.prefix != b.prefix || a.checkout == b.checkout || len(branches) == 0 {
		return a, b, false
	}
	for _, name := range branches {
		ref := "refs/heads/" + name
		if a.branches[name] == "" || b.branches[name] == "" {
			return a, b, false
		}
		x := runWorktreeGit(t, left, "rev-parse", ref)
		y := runWorktreeGit(t, right, "rev-parse", ref)
		root := deviceRoot(left, x)
		if root == "" || root != deviceRoot(right, y) {
			return a, b, false
		}
		if x != y && !gitworktree.IsAncestor(left, y, x) && !gitworktree.IsAncestor(right, x, y) {
			return a, b, false
		}
		// Keep both high-water marks. Using the older tip for both would
		// let the newer clone rewind behind its own point of confirmation.
		a.base[name], b.base[name] = x, y
	}
	a.link = uuid.NewString()
	b.link = a.link
	return a, b, true
}

type deviceEvidence struct {
	link     string
	head     gitworktree.Head
	verified bool
	dirty    map[string]bool
}

func (b deviceBinding) observe(t *testing.T) deviceEvidence {
	t.Helper()
	c, err := gitworktree.Locate(b.dir)
	if err != nil {
		t.Fatal(err)
	}
	h, err := c.ReadHead()
	if err != nil {
		t.Fatal(err)
	}
	now := observeDevice(t, b.dir, h.Branch)
	ok := b.checkout == now.checkout && b.origin == now.origin && b.prefix == now.prefix &&
		h.Commit != "" && b.branches[h.Branch] != "" && b.branches[h.Branch] == now.branches[h.Branch] && c.CheckOperation() == nil &&
		gitworktree.IsAncestor(b.dir, b.base[h.Branch], h.Commit)
	changes, err := gitworktree.ReadChanges(b.dir)
	if err != nil {
		t.Fatal(err)
	}
	dirty := map[string]bool{}
	for _, change := range changes {
		dirty[change.Path] = true
		dirty[change.From] = true
	}
	return deviceEvidence{b.link, h, ok, dirty}
}

type deviceDelivery struct {
	doc   db.PortableMap
	repos map[string]deviceEvidence
}

// Resolve the confirmed local checkout IDs against this database on each
// open. A verified directory move retains its link. A replacement clone
// cannot inherit one just by appearing under the same name.
func (d *mapDevice) resolve(bindings map[string]deviceBinding) map[string]deviceBinding {
	d.t.Helper()
	roots, err := db.GetActiveRoots(d.database, d.id)
	if err != nil || len(roots) != 1 {
		d.t.Fatalf("expected one project root: %v %v", roots, err)
	}
	saved, err := db.RepositoryBindings(d.database, roots[0].ID)
	if err != nil {
		d.t.Fatal(err)
	}
	local := map[string]deviceBinding{}
	for folder, id := range saved {
		for _, b := range bindings {
			if id == b.checkout && b.link != "" {
				b.dir = filepath.Join(d.project, folder)
				local[folder] = b
			}
		}
	}
	return local
}

func (d *mapDevice) capture(bindings map[string]deviceBinding) deviceDelivery {
	packet := deviceDelivery{d.snapshot(), map[string]deviceEvidence{}}
	local := d.resolve(bindings)
	// The rehearsal uses link/relative-path in transit. Never apply this
	// intermediate document directly to the manual v1 import endpoint.
	byLink := map[string][]string{}
	for _, sys := range packet.doc.Systems {
		for i, path := range sys.Files {
			folder := ""
			for candidate := range local {
				if len(candidate) > len(folder) && strings.HasPrefix(path, candidate+"/") {
					folder = candidate
				}
			}
			link := local[folder].link
			if link == "" {
				d.t.Fatal("unpaired source file", path)
			}
			name := strings.TrimPrefix(path, folder+"/")
			sys.Files[i] = link + "/" + name
			byLink[link] = append(byLink[link], name)
		}
	}
	for _, b := range local {
		source := b.observe(d.t)
		paths := byLink[b.link]
		// Git status omits paths marked assume-unchanged. Check the actual
		// bytes with Git's clean filters, and keep unrelated dirty paths local.
		c, err := gitworktree.Locate(b.dir)
		if err != nil {
			d.t.Fatal(err)
		}
		tree, err := c.TreeBlobs(source.head.Commit)
		if err != nil {
			d.t.Fatal(err)
		}
		working, err := gitworktree.WorkingBlobs(b.dir, paths)
		if err != nil {
			d.t.Fatal(err)
		}
		held := map[string]bool{}
		for _, name := range paths {
			if source.dirty[name] || working[name] == "" || working[name] != tree[b.prefix+name] {
				held[name] = true
			}
		}
		source.dirty = held
		packet.repos[b.link] = source
	}
	return packet
}

// Rehearsal only. No new import mode, transport or persistent queue. Keep a
// whole system waiting if any assignment lacks evidence. The real importer
// remains responsible for conflicts, idempotency and local file IDs.
func (d *mapDevice) receive(packet deviceDelivery, bindings map[string]deviceBinding) map[string]string {
	d.t.Helper()
	checks := map[string]deviceComparison{}
	local := d.resolve(bindings)
	folders := map[string]string{}
	for folder, b := range local {
		folders[b.link] = folder
		checks[b.link] = compareDevice(d.t, packet.repos[b.link], b)
	}
	wait := map[string]string{}
	ready := db.PortableMap{Version: 1, Systems: []db.PortableSystem{}}
	parents := map[string]bool{}
	for _, sys := range packet.doc.Systems {
		parents[sys.ParentID] = true
	}
	for _, sys := range packet.doc.Systems {
		// v1 carries no ownership for an empty system or branch provenance
		// for a hierarchy. Leave the entire family for explicit review.
		if sys.ParentID != "" || len(sys.Files) == 0 || parents[sys.ID] {
			wait[sys.ID] = "ownership"
			continue
		}
		sys.Files = slices.Clone(sys.Files)
		for i, path := range sys.Files {
			link, rel, found := strings.Cut(path, "/")
			check, ok := checks[link]
			if !found || !ok {
				wait[sys.ID] = "repository"
				break
			}
			name, reason := check.match(rel)
			if reason != "" {
				wait[sys.ID] = reason
				break
			}
			folder := folders[link]
			working, err := gitworktree.WorkingBlobs(local[folder].dir, []string{name})
			if err != nil {
				d.t.Fatal(err)
			}
			if working[name] != check.to[check.prefix+name] {
				wait[sys.ID] = "local"
				break
			}
			if folder != "" {
				name = folder + "/" + name
			}
			sys.Files[i] = name
		}
		if wait[sys.ID] == "" {
			ready.Systems = append(ready.Systems, sys)
		}
	}
	if len(ready.Systems) == 0 {
		return wait
	}
	before := d.journal()
	preview := d.request("preview", &ready)
	var plan db.MapImportPlan
	if preview.Code != 200 || json.Unmarshal(preview.Body.Bytes(), &plan) != nil || d.journal() != before {
		d.t.Fatalf("%s preview: %s", d.id, preview.Body)
	}
	result := d.request("import", &ready)
	if plan.Blocked() {
		if result.Code != 409 || d.journal() != before {
			d.t.Fatalf("blocked import changed the map: %s", result.Body)
		}
		for _, sys := range ready.Systems {
			wait[sys.ID] = "review"
		}
	} else if result.Code != 200 || result.Body.String() != preview.Body.String() {
		d.t.Fatalf("%s import: %d %s", d.id, result.Code, result.Body)
	}
	return wait
}

type deviceComparison struct {
	reason, prefix   string
	from, to         map[string]string
	sender, receiver deviceEvidence
}

// All history checks run on the receiving clone, including when behind.
// Fetching a missing commit is an explicit, separate step in the tests.
func compareDevice(t *testing.T, source deviceEvidence, b deviceBinding) deviceComparison {
	t.Helper()
	target := b.observe(t)
	c := deviceComparison{sender: source, receiver: target, prefix: b.prefix}
	left, right := source.head.Commit, target.head.Commit
	switch {
	case source.link == "" || source.link != target.link:
		c.reason = "repository"
	case source.head.Branch != target.head.Branch:
		c.reason = "branch"
	case !source.verified || !target.verified:
		c.reason = "lifetime"
	case left != right && !gitworktree.IsAncestor(b.dir, left, right) && !gitworktree.IsAncestor(b.dir, right, left):
		c.reason = "history"
	default:
		checkout, err := gitworktree.Locate(b.dir)
		if err != nil {
			t.Fatal(err)
		}
		c.from, err = checkout.TreeBlobs(left)
		if err != nil {
			t.Fatal(err)
		}
		c.to, err = checkout.TreeBlobs(right)
		if err != nil {
			t.Fatal(err)
		}
	}
	return c
}

func uniquePath(tree map[string]string, blob string) string {
	var match string
	for path, id := range tree {
		if id == blob {
			if match != "" {
				return ""
			}
			match = path
		}
	}
	return match
}

func (c deviceComparison) match(name string) (string, string) {
	if c.reason != "" {
		return "", c.reason
	}
	key := c.prefix + name
	blob := c.from[key]
	if blob == "" || c.sender.dirty[name] {
		return "", "source"
	}
	if c.receiver.dirty[name] {
		return "", "local"
	}
	if c.to[key] == blob {
		return name, ""
	}
	// Only a unique, byte-identical move inside this project qualifies.
	// Do not guess when the old name has been reused or a copy exists.
	if c.to[key] == "" && uniquePath(c.from, blob) == key {
		next := uniquePath(c.to, blob)
		if rel, ok := strings.CutPrefix(next, c.prefix); ok && rel != "" && c.from[next] == "" && !c.receiver.dirty[rel] {
			return rel, ""
		}
	}
	return "", "file"
}

func (d *mapDevice) deliver(packet deviceDelivery, bindings map[string]deviceBinding, want map[string]string) {
	d.t.Helper()
	if got := d.receive(packet, bindings); !reflect.DeepEqual(got, want) {
		d.t.Fatalf("%s held %v, want %v", d.id, got, want)
	}
}

func devicePair(t *testing.T, origin string) (*mapDevice, *mapDevice, map[string]deviceBinding, map[string]deviceBinding) {
	t.Helper()
	left, right := filepath.Join(t.TempDir(), "desktop"), filepath.Join(t.TempDir(), "another folder")
	cloneDeviceRepo(t, origin, left)
	cloneDeviceRepo(t, origin, right)
	a, b, ok := confirmDevices(t, left, right, "main")
	if !ok {
		t.Fatal("could not confirm test clones")
	}
	return openDevice(t, "desktop", left), openDevice(t, "laptop", right), map[string]deviceBinding{"": a}, map[string]deviceBinding{"": b}
}
