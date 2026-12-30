package db

import (
	"encoding/json"
	"errors"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestPortableMapRoundTrip(t *testing.T) {
	source := meaningFixture(t)
	root := Root{WorkspaceID: "ws", ID: "root"}
	notes, color, description := "Check returns", "#3c7d76", "Customer returns"
	parent := "orders"
	must(t, UpsertSystem(source, System{ID: "refunds", WorkspaceID: "ws", ParentID: &parent, Name: "Refunds",
		Source: "agent", Depth: 1, AgentNotes: &notes, Description: &description, Color: &color}))
	_, err := source.Exec(`UPDATE systems SET color='#3b6ea5' WHERE color IS NULL`)
	must(t, err)
	must(t, UpsertFile(source, File{ID: "local-id", RootID: "root", Path: filepath.Join(t.TempDir(), "private", "pay.ts"),
		RelPath: filepath.Join("src", "pay.ts"), SystemID: &parent, ContentHash: "private-hash", Language: "typescript"}))
	doc, err := ExportPortableMap(source, root)
	must(t, err)
	raw, err := json.Marshal(doc)
	must(t, err)
	for _, secret := range []string{"local-id", "loose.ts", "private", "workspaceId", "rootId", "typescript", "position", "createdAt"} {
		if strings.Contains(string(raw), secret) {
			t.Fatalf("export included %s: %s", secret, raw)
		}
	}
	if !reflect.DeepEqual(doc.Systems[0].Files, []string{"billing.ts", "cart.ts", "src/pay.ts"}) {
		t.Fatalf("paths: %s", raw)
	}
	target, err := Open(t.TempDir())
	must(t, err)
	defer target.Close()
	other := Root{ID: "other-root", WorkspaceID: "other", Path: t.TempDir(), Branch: "dev", IsPrimary: true}
	must(t, UpsertWorkspace(target, Workspace{ID: other.WorkspaceID, Name: "new checkout"}))
	must(t, UpsertRoot(target, other))
	for _, name := range []string{"billing.ts", "cart.ts", "src/pay.ts", "refund.ts"} {
		must(t, UpsertFile(target, File{ID: "new-" + name, RootID: other.ID, Path: filepath.Join(other.Path, name), RelPath: filepath.FromSlash(name), Language: "typescript"}))
	}
	// Input order need not be the creation order.
	doc.Systems[0], doc.Systems[2] = doc.Systems[2], doc.Systems[0]
	agent := MeaningActor{Kind: "agent", Agent: "porter"}
	preview, result, err := ImportPortableMap(target, other, agent, doc, false)
	must(t, err)
	if preview.Blocked() || preview.Assign != 4 || len(preview.Create) != 3 || len(result.Changes) != 0 {
		t.Fatalf("preview: %+v, %+v", preview, result)
	}
	empty, err := ExportPortableMap(target, other)
	must(t, err)
	if len(empty.Systems) != 0 {
		t.Fatal("preview wrote systems")
	}
	plan, result, err := ImportPortableMap(target, other, agent, doc, true)
	must(t, err)
	if !reflect.DeepEqual(plan, preview) || len(result.Assignments) != 4 || systemOf(t, target, "new-refund.ts") != "refunds" {
		t.Fatalf("apply: %+v, %+v", plan, result)
	}
	again, err := ExportPortableMap(target, other)
	must(t, err)
	got, err := json.Marshal(again)
	must(t, err)
	if string(got) != string(raw) {
		t.Fatalf("round trip: %s, wanted %s", got, raw)
	}
	plan, _, err = ImportPortableMap(target, other, agent, doc, true)
	must(t, err)
	if plan.Blocked() || plan.Assign != 0 || len(plan.Create) != 0 {
		t.Fatalf("replay: %+v", plan)
	}
	events, err := GetStructuralEvents(target, other.WorkspaceID, 0)
	must(t, err)
	if len(events) != 7 {
		t.Fatalf("journal: %+v", events)
	}
	var ids []int64
	for _, e := range events {
		if e.Actor != "agent" || !strings.Contains(e.Detail, "porter") || e.RootID != other.ID || e.Branch != other.Branch {
			t.Fatalf("attribution: %+v", e)
		}
		ids = append(ids, e.ID)
	}
	_, err = UndoMeaningEvents(target, other.WorkspaceID, human, ids)
	must(t, err)
	after, err := ExportPortableMap(target, other)
	must(t, err)
	if !reflect.DeepEqual(after, empty) || systemOf(t, target, "new-refund.ts") != "" {
		t.Fatalf("undo: %+v", after)
	}
}

func TestPortableMapConflictsStopTheBatch(t *testing.T) {
	database := meaningFixture(t)
	root := Root{WorkspaceID: "ws", ID: "root"}
	doc := PortableMap{Version: 1, Systems: []PortableSystem{
		{ID: "new", Name: "New", Files: []string{"loose.ts"}},
		{ID: "orders", Name: "Renamed", Files: []string{"missing.ts", "refund.ts"}},
		{ID: "collision", Name: "Payments", Files: []string{}},
	}}
	plan, result, err := ImportPortableMap(database, root, human, doc, true)
	must(t, err)
	if len(plan.Conflicts) != 3 || len(plan.Missing) != 1 || len(result.Changes) != 0 || systemOf(t, database, "loose") != "" {
		t.Fatalf("plan: %+v, result: %+v", plan, result)
	}
	doc.Systems = doc.Systems[:1]
	plan, _, err = ImportPortableMap(database, root, human, doc, false)
	must(t, err)
	if plan.Blocked() {
		t.Fatalf("unexpected conflicts: %+v", plan)
	}
	_, err = ApplyMeaningEdits(database, "ws", human, []MeaningEdit{{Op: MeaningAssign, SystemID: "orders", FileIDs: []string{"loose"}}})
	must(t, err)
	plan, _, err = ImportPortableMap(database, root, human, doc, true)
	must(t, err)
	if !plan.Blocked() || systemOf(t, database, "loose") != "orders" {
		t.Fatalf("stale preview overwrote an edit: %+v", plan)
	}
	if system, err := GetSystem(database, "new"); err != nil || system != nil {
		t.Fatalf("partial import: %+v %v", system, err)
	}
}

func TestPortableMapPendingFiles(t *testing.T) {
	database := meaningFixture(t)
	root := Root{WorkspaceID: "ws", ID: "root"}
	state := BranchMapState{WorkspaceID: "ws", LiveBranch: "main", RootBranch: "main", Pending: map[string]string{"other-branch.ts": "orders"}}
	must(t, SaveBranchMapState(database, state))
	doc, err := ExportPortableMap(database, root)
	must(t, err)
	state.Pending["loose.ts"] = "orders"
	must(t, SaveBranchMapState(database, state))
	if _, err := ExportPortableMap(database, root); !errors.Is(err, ErrMeaningConflict) {
		t.Fatalf("export during a switch: %v", err)
	}
	if _, _, err := ImportPortableMap(database, root, human, doc, true); !errors.Is(err, ErrMeaningConflict) {
		t.Fatalf("import during a switch: %v", err)
	}
}

func TestPortableMapValidation(t *testing.T) {
	for _, path := range []string{"", ".", "../a", "/a", "a//b", "a/../b", "a/./b", "C:/a", "a\\b", "a\x00b", "repeat.ts"} {
		doc := PortableMap{Version: 1, Systems: []PortableSystem{{ID: "a", Name: "A", Files: []string{"repeat.ts", path}}}}
		if _, err := doc.orderedSystems(); !errors.Is(err, ErrMeaningEdit) {
			t.Errorf("accepted %q", path)
		}
	}
	a := PortableSystem{ID: "a", Name: "A", ParentID: "b", Files: []string{}}
	b := PortableSystem{ID: "b", Name: "B", ParentID: "a", Files: []string{}}
	for _, doc := range []PortableMap{
		{Version: 2, Systems: []PortableSystem{}}, {Version: 1},
		{Version: 1, Systems: []PortableSystem{a, b}}, {Version: 1, Systems: []PortableSystem{a}},
		{Version: 1, Systems: []PortableSystem{{ID: "~", Name: "A", Files: []string{}}}},
		{Version: 1, Systems: []PortableSystem{{ID: "a", Name: "A", Files: []string{}}, {ID: "a", Name: "B", Files: []string{}}}},
	} {
		if _, err := doc.orderedSystems(); !errors.Is(err, ErrMeaningEdit) {
			t.Errorf("accepted %+v", doc)
		}
	}
}
