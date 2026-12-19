package db

import (
	"context"
	"database/sql"
	"testing"
)

// A branch's map is its parent's map with its own changes on top; merging
// brings the changes back, and clashes wait for a person.

func liveMap(t *testing.T, sqlDB *sql.DB) (MapModel, map[string]bool) {
	t.Helper()
	model, observed, err := ReadLiveMap(sqlDB, "ws", "root")
	must(t, err)
	return model, observed
}

func materialize(t *testing.T, sqlDB *sql.DB, model MapModel) MaterializedMap {
	t.Helper()
	ctx := context.Background()
	conn, err := sqlDB.Conn(ctx)
	must(t, err)
	defer conn.Close()
	result, err := MaterializeMap(ctx, conn, "ws", "root", model)
	must(t, err)
	return result
}

func TestABranchLayerHoldsOnlyWhatTheBranchChanged(t *testing.T) {
	sqlDB := meaningFixture(t)
	main, observed := liveMap(t, sqlDB)
	root := CaptureLayer(nil, MapModel{}, main, observed, nil)
	maps := map[string]BranchMap{"main": {Branch: "main", Layer: root}}
	if got := ResolveBranchMap(maps, "main"); !SameLayer(CaptureLayer(nil, MapModel{}, got, observed, nil), root) {
		t.Fatal("the root branch's map does not round-trip")
	}

	// feature renames Orders and moves loose.ts into Payments.
	_, err := ApplyMeaningEdits(sqlDB, "ws", human, []MeaningEdit{
		{Op: MeaningRename, SystemID: "orders", Name: "Checkout"},
		{Op: MeaningAssign, SystemID: "payments", FileIDs: []string{"loose"}},
	})
	must(t, err)
	live, observed := liveMap(t, sqlDB)
	layer := CaptureLayer(nil, main, live, observed, nil)
	if entry := layer[mapSystemKey("orders", "name")]; entry.From != "Orders" || entry.To != "Checkout" {
		t.Fatalf("rename not in the layer: %#v", layer)
	}
	if entry := layer[mapFileKey("loose.ts")]; entry.From != mapFileUnassigned || entry.To != "payments" {
		t.Fatalf("file move not in the layer: %#v", layer)
	}
	if _, ok := layer[mapSystemKey("payments", "name")]; ok {
		t.Fatal("an unchanged system is in the layer")
	}

	// Main renames Payments afterwards: feature keeps its own changes and
	// receives main's.
	mainNext := main.clone()
	mainNext[mapSystemKey("payments", "name")] = "Billing"
	maps = map[string]BranchMap{
		"main":    {Branch: "main", Layer: CaptureLayer(nil, MapModel{}, mainNext, observed, nil)},
		"feature": {Branch: "feature", Parent: "main", Layer: layer},
	}
	feature := ResolveBranchMap(maps, "feature")
	if feature.Name("orders") != "Checkout" || feature.Name("payments") != "Billing" {
		t.Fatalf("feature's map: orders=%q payments=%q", feature.Name("orders"), feature.Name("payments"))
	}
}

func TestACaptureNeverForgetsAFileItCannotSee(t *testing.T) {
	old := MapLayer{mapFileKey("only-on-feature.ts"): {From: "", To: "orders"}}
	live := MapModel{mapSystemKey("orders", "exists"): "1"}
	next := CaptureLayer(old, MapModel{mapSystemKey("orders", "exists"): "1"}, live, map[string]bool{}, nil)
	if next[mapFileKey("only-on-feature.ts")].To != "orders" {
		t.Fatalf("an unseen file was forgotten: %#v", next)
	}
	// A file still waiting to be placed after a switch keeps its entry too.
	next = CaptureLayer(old, MapModel{}, MapModel{mapFileKey("only-on-feature.ts"): mapFileUnassigned},
		map[string]bool{"only-on-feature.ts": true}, map[string]string{"only-on-feature.ts": "orders"})
	if next[mapFileKey("only-on-feature.ts")].To != "orders" {
		t.Fatalf("a pending file was overwritten: %#v", next)
	}
}

func TestMergingAppliesWhatDoesNotClashAndHoldsSystemsThatDo(t *testing.T) {
	base := MapModel{
		mapSystemKey("a", "exists"): "1", mapSystemKey("a", "name"): "Orders",
		mapSystemKey("b", "exists"): "1", mapSystemKey("b", "name"): "Payments",
		mapFileKey("x.ts"): "a",
	}
	// The branch deletes Payments, renames Orders, and adds Refunds.
	layer := MapLayer{
		mapSystemKey("a", "name"):   {From: "Orders", To: "Checkout"},
		mapSystemKey("b", "exists"): {From: "1", To: ""},
		mapSystemKey("b", "name"):   {From: "Payments", To: ""},
		mapSystemKey("c", "exists"): {From: "", To: "1"},
		mapSystemKey("c", "name"):   {From: "", To: "Refunds"},
		mapFileKey("x.ts"):          {From: "a", To: "c"},
	}
	// Meanwhile main renamed Payments.
	target := base.clone()
	target[mapSystemKey("b", "name")] = "Billing"
	plan := PlanMapMerge(layer, target)
	if plan.Applied.Name("a") != "Checkout" || plan.Applied.Name("c") != "Refunds" || plan.Applied[mapFileKey("x.ts")] != "c" {
		t.Fatalf("clean changes not applied: %#v", plan.Applied)
	}
	if !plan.Applied.has("b") || plan.Applied.Name("b") != "Billing" {
		t.Fatalf("a system with a clash was changed: %#v", plan.Applied)
	}
	keys := map[string]bool{}
	for _, conflict := range plan.Conflicts {
		keys[conflict.Key] = true
	}
	if !keys[mapSystemKey("b", "name")] || !keys[mapSystemKey("b", "exists")] || len(keys) != 2 {
		t.Fatalf("the clash should hold Payments whole: %#v", plan.Conflicts)
	}
}

func TestArchiveBranchKeepsDescendantsAndOpenChoices(t *testing.T) {
	d := meaningFixture(t)
	must(t, SaveBranchMapState(d, BranchMapState{WorkspaceID: "ws", LiveBranch: "topic", RootBranch: "main"}))
	must(t, SaveBranchMap(d, BranchMap{WorkspaceID: "ws", Branch: "topic", Parent: "main", Origin: "old"}))
	must(t, SaveBranchMap(d, BranchMap{WorkspaceID: "ws", Branch: "child", Parent: "topic"}))
	choice := []BranchMapConflict{{Key: "s/orders/name", Ours: "One", Theirs: "Two"}}
	must(t, SaveBranchMapConflicts(d, "ws", "main", "topic", choice))
	must(t, SaveBranchMapConflicts(d, "ws", "topic", "child", choice))
	must(t, ArchiveBranchMap(d, "ws", "topic"))
	must(t, SaveBranchMap(d, BranchMap{WorkspaceID: "ws", Branch: "topic", Parent: "main", Origin: "new"}))
	maps, err := GetBranchMaps(d, "ws")
	must(t, err)
	state, err := GetBranchMapState(d, "ws")
	must(t, err)
	old := state.LiveBranch
	if old == "topic" || maps[old].Origin != "old" || maps["child"].Parent != old || maps["topic"].Origin != "new" {
		t.Fatalf("replaced the wrong map: %+v", maps)
	}
	for into, from := range map[string]string{"main": old, old: "child"} {
		conflicts, err := GetBranchMapConflicts(d, "ws", into)
		must(t, err)
		if len(conflicts) != 1 || conflicts[0].From != from || conflicts[0].Theirs != "Two" {
			t.Fatalf("lost choice on %s: %+v", into, conflicts)
		}
	}
}

func TestAMapStaysWholeWhenLayersMeet(t *testing.T) {
	model := sanitizeMap(MapModel{
		mapSystemKey("a", "exists"): "1", mapSystemKey("a", "parent"): "b",
		mapSystemKey("b", "exists"): "1", mapSystemKey("b", "parent"): "a",
		mapSystemKey("c", "exists"): "1", mapSystemKey("c", "parent"): "gone",
		mapSystemKey("gone", "name"): "Ghost",
		mapFileKey("x.ts"):           "gone",
	})
	if model[mapSystemKey("a", "parent")] != "" || model[mapSystemKey("b", "parent")] != "a" {
		t.Fatalf("cycle not cut at the smallest ID: %#v", model)
	}
	if model[mapSystemKey("c", "parent")] != "" || model[mapSystemKey("gone", "name")] != "" {
		t.Fatalf("missing parent kept: %#v", model)
	}
	if model[mapFileKey("x.ts")] != mapFileUnassigned {
		t.Fatalf("file in a missing system: %#v", model)
	}
}

func TestMaterializingAMapLeavesSheetsAndHistoryAlone(t *testing.T) {
	sqlDB := meaningFixture(t)
	main, _ := liveMap(t, sqlDB)
	sheet := &Sheet{ID: "plan", WorkspaceID: "ws", Name: "Plan"}
	must(t, CreateSheet(sqlDB, sheet))
	payments := "payments"
	must(t, AddSheetElement(sqlDB, &SheetElement{ID: "el", SheetID: "plan", SystemID: &payments, Label: "Payments"}))

	// A branch where Payments does not exist and Orders is renamed.
	branch := main.clone()
	for key := range branch {
		if id, _, ok := MapKeySystem(key); ok && id == "payments" {
			delete(branch, key)
		}
	}
	branch[mapSystemKey("orders", "name")] = "Checkout"
	branch[mapFileKey("new-on-branch.ts")] = "orders"
	result := materialize(t, sqlDB, branch)
	if !result.Changed || result.Pending["new-on-branch.ts"] != "orders" {
		t.Fatalf("materialize: %#v", result)
	}
	systems, err := GetSystems(sqlDB, "ws")
	must(t, err)
	for _, system := range systems {
		if system.ID == "payments" {
			t.Fatal("payments is still on the branch's map")
		}
	}
	elements, err := GetSheetElements(sqlDB, "plan")
	must(t, err)
	if len(elements) != 1 || elements[0].SystemID == nil || *elements[0].SystemID != "payments" {
		t.Fatalf("the sheet lost its reference: %#v", elements)
	}
	if len(journal(t, sqlDB)) != 0 {
		t.Fatal("a branch switch was journaled")
	}

	// Back on main, Payments returns with the same identity.
	materialize(t, sqlDB, main)
	back, _ := liveMap(t, sqlDB)
	if back.Name("payments") != "Payments" || back.Name("orders") != "Orders" {
		t.Fatalf("main's map did not come back: %#v", back)
	}
}

func TestAPendingFileIsPlacedWhenItArrives(t *testing.T) {
	sqlDB := meaningFixture(t)
	must(t, UpsertFile(sqlDB, File{ID: "late", RootID: "root", Path: "/s/late.ts", RelPath: "late.ts", Language: "typescript"}))
	left, changed, err := ApplyPendingFiles(sqlDB, "ws", "root", map[string]string{"late.ts": "payments", "never.ts": "orders"})
	must(t, err)
	if !changed || systemOf(t, sqlDB, "late") != "payments" {
		t.Fatal("pending file not placed")
	}
	if left["never.ts"] != "orders" || len(left) != 1 {
		t.Fatalf("left: %#v", left)
	}
}

func TestAnEditOnAShadowMapChangesOnlyThatBranch(t *testing.T) {
	sqlDB := meaningFixture(t)
	main, _ := liveMap(t, sqlDB)
	ctx := context.Background()
	shadow, err := OpenShadowMap(ctx, sqlDB, "ws", "root", main, ShadowFiles{Root: "/wt", Added: []string{"src/new.ts"}, Deleted: []string{"loose.ts"}})
	must(t, err)
	result, err := ApplyMeaningEditsOn(sqlDB, &MeaningTarget{Shadow: shadow, RootID: "root", Branch: "feature"}, "ws",
		MeaningActor{Kind: "agent", Agent: "claude"}, []MeaningEdit{
			{Op: MeaningRename, SystemID: "payments", Name: "Billing"},
			{Op: MeaningAssign, SystemID: "payments", FileIDs: []string{ShadowFileID("src/new.ts")}},
		})
	must(t, err)
	if len(result.Changes) != 2 {
		t.Fatalf("changes: %#v", result.Changes)
	}
	branch, observed, err := shadow.Read()
	must(t, err)
	shadow.Close()
	if branch.Name("payments") != "Billing" || branch[mapFileKey("src/new.ts")] != "payments" || observed["loose.ts"] {
		t.Fatalf("shadow map: %#v", branch)
	}
	live, _ := liveMap(t, sqlDB)
	if live.Name("payments") != "Payments" {
		t.Fatal("the live map changed")
	}
	events := journal(t, sqlDB)
	if len(events) == 0 || events[0].Branch != "feature" {
		t.Fatalf("the edit is not in feature's history: %#v", events)
	}
	// The connection went back to the pool clean.
	for i := 0; i < 4; i++ {
		var count int
		must(t, sqlDB.QueryRow(`SELECT count(*) FROM sqlite_temp_master`).Scan(&count))
		if count != 0 {
			t.Fatal("a pooled connection still has shadow tables")
		}
	}
}

func TestMergedChangesBecomeOrdinaryMeaningEdits(t *testing.T) {
	sqlDB := meaningFixture(t)
	before, _ := liveMap(t, sqlDB)
	after := before.clone()
	after[mapSystemKey("new", "exists")] = "1"
	after[mapSystemKey("new", "name")] = "Shipping"
	after[mapSystemKey("new", "parent")] = "orders"
	after[mapSystemKey("payments", "name")] = "Billing"
	after[mapFileKey("loose.ts")] = "new"
	after[mapFileKey("not-here.ts")] = "payments"
	for key := range after {
		if id, _, ok := MapKeySystem(key); ok && id == "refunds" {
			delete(after, key)
		}
	}
	after[mapFileKey("refund.ts")] = "orders"
	changes := MapLayer{}
	for key, value := range after {
		if before[key] != value {
			changes[key] = LayerEntry{From: before[key], To: value}
		}
	}
	for key, value := range before {
		if _, ok := after[key]; !ok {
			changes[key] = LayerEntry{From: value, To: ""}
		}
	}
	fileIDs := map[string]string{"cart.ts": "cart", "billing.ts": "billing", "refund.ts": "refund", "loose.ts": "loose"}
	edits, pending := MapChangesToEdits(changes, before, after, fileIDs)
	if pending["not-here.ts"] != "payments" {
		t.Fatalf("pending: %#v", pending)
	}
	for _, edit := range edits {
		if _, err := ApplyMeaningEdits(sqlDB, "ws", human, []MeaningEdit{edit}); err != nil {
			t.Fatalf("%s: %v", edit.Op, err)
		}
	}
	got, _ := liveMap(t, sqlDB)
	if got.Name("new") != "Shipping" || got[mapSystemKey("new", "parent")] != "orders" ||
		got.Name("payments") != "Billing" || got.has("refunds") ||
		systemOf(t, sqlDB, "loose") != "new" || systemOf(t, sqlDB, "refund") != "orders" {
		t.Fatalf("merge did not land: %#v", got)
	}
	if len(journal(t, sqlDB)) == 0 {
		t.Fatal("a merge must be in the history")
	}
}
