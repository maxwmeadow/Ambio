package db

import (
	"encoding/json"
	"path/filepath"
	"testing"
)

func TestRepositoryMovePreservesIndexedAndNativePaths(t *testing.T) {
	for _, native := range []bool{false, true} {
		database := meaningFixture(t)
		root := Root{ID: "root", WorkspaceID: "ws", Path: t.TempDir()}
		const from, to = "src/café", "Client UI/app"
		const suffix = "/model/data.ts"
		relative := from + suffix
		if native {
			relative = filepath.FromSlash(relative)
		}
		must(t, BindRepository(database, root.ID, from, "checkout"))
		_, err := database.Exec("UPDATE files SET path=?,rel_path=? WHERE id='loose'", filepath.Join(root.Path, relative), relative)
		must(t, err)
		must(t, MoveRepository(database, root, from, to, "checkout", "checkout", "", ""))
		file, err := GetFileByRelPath(database, root.ID, to+suffix)
		if err != nil || file == nil || file.ID != "loose" || file.Path != filepath.Join(root.Path, to+suffix) {
			t.Fatalf("moving %q lost the indexed file: %+v %v", relative, file, err)
		}
	}
}

func TestRepositoryMoveRollbackAndInactivePaths(t *testing.T) {
	database := meaningFixture(t)
	root := Root{ID: "root", WorkspaceID: "ws", Path: t.TempDir()}
	const from = "api"
	const to = "services/café"
	const file = "api/events.ts"
	const moved = "services/café/events.ts"
	must(t, BindRepository(database, root.ID, from, "checkout"))
	state := nestedMap{Repos: map[string]*repositoryMap{from: {
		Active: "main", Pending: map[string]string{file: "orders"},
		Branches: map[string]nestedLayer{"main": {}, "feature": {Parent: "main", Layer: MapLayer{
			mapFileKey(file):                 {To: "payments", Requires: map[string]string{file: "blob"}},
			mapSystemKey("payments", "name"): {To: "Billing", Requires: map[string]string{file: "blob", "api-old/sibling.ts": "other"}},
		}}},
	}}}
	data, err := json.Marshal(state)
	must(t, err)
	_, err = database.Exec("INSERT INTO nested_branch_maps(root_id,state_json) VALUES(?,?)", root.ID, string(data))
	must(t, err)
	_, err = database.Exec("UPDATE files SET path=?,rel_path=? WHERE id='loose'", filepath.Join(root.Path, file), filepath.FromSlash(file))
	must(t, err)
	_, err = database.Exec("CREATE TRIGGER fail_move BEFORE UPDATE ON files BEGIN SELECT RAISE(ABORT,'move interrupted'); END")
	must(t, err)
	move := func() error { return MoveRepository(database, root, from, to, "checkout", "checkout", "", "") }
	if move() == nil {
		t.Fatal("expected interrupted move")
	}
	check := func(folder, path string) {
		t.Helper()
		bindings, err := RepositoryBindings(database, root.ID)
		must(t, err)
		saved, err := readNestedMap(database, root.ID)
		must(t, err)
		repo := saved.Repos[folder]
		if len(bindings) != 1 || bindings[folder] != "checkout" || repo == nil || repo.Pending[path] != "orders" {
			t.Fatalf("inconsistent bindings or pending assignments: %v %+v", bindings, saved)
		}
		layer := repo.Branches["feature"].Layer
		placement := layer[mapFileKey(path)]
		required := layer[mapSystemKey("payments", "name")].Requires
		if placement.To != "payments" || placement.Requires[path] != "blob" || required[path] != "blob" || required["api-old/sibling.ts"] != "other" {
			t.Fatalf("wrong layer: %+v", layer)
		}
		var rel, abs string
		must(t, database.QueryRow("SELECT path,rel_path FROM files WHERE id='loose'").Scan(&abs, &rel))
		if filepath.ToSlash(rel) != path || abs != filepath.Join(root.Path, path) {
			t.Fatalf("wrong paths: %q %q", rel, abs)
		}
	}
	check(from, file)
	_, err = database.Exec("DROP TRIGGER fail_move")
	must(t, err)
	must(t, move())
	check(to, moved)
	if move() == nil {
		t.Fatal("stale move succeeded")
	}
}
