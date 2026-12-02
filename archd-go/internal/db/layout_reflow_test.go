package db

import (
	"database/sql"
	"math"
	"testing"
)

// A frame closes the gap a departing member leaves, among the members Ambio
// placed. The fixture is the ambio-history-demo case: Restock started inside
// Pantry Alerts, Pantry Reminders was nested into the slot to its right, and
// an agent then moved Restock out to Household.

func reflowFixture(t *testing.T, placedBy map[string]string) *sql.DB {
	t.Helper()
	sqlDB, err := Open(t.TempDir())
	must(t, err)
	t.Cleanup(func() { _ = sqlDB.Close() })
	must(t, UpsertWorkspace(sqlDB, Workspace{ID: "ws", Name: "pantry"}))
	household, alerts := "household", "alerts"
	for _, system := range []System{
		{ID: "household", WorkspaceID: "ws", Name: "Household", Source: "user"},
		{ID: "alerts", WorkspaceID: "ws", Name: "Pantry Alerts", Source: "user", ParentID: &household, Depth: 1},
		{ID: "restock", WorkspaceID: "ws", Name: "Restock", Source: "user", ParentID: &alerts, Depth: 2},
		{ID: "reminders", WorkspaceID: "ws", Name: "Pantry Reminders", Source: "user", ParentID: &alerts, Depth: 2},
	} {
		must(t, UpsertSystem(sqlDB, system))
	}
	by := func(id string) string {
		if value, ok := placedBy[id]; ok {
			return value
		}
		return PlacedByAuto
	}
	_, err = ApplyFloorLayoutBatch(sqlDB, "ws", []FloorLayout{
		systemLayout("household", nil, 600, 150, 548.46, 653.7, by("household")),
		systemLayout("alerts", &household, 12, 34.8, 524.46, 325.6, by("alerts")),
		systemLayout("restock", &alerts, 12, 34.8, 244.46, 278.8, by("restock")),
		systemLayout("reminders", &alerts, 268.46, 34.8, 244, 278.8, by("reminders")),
	})
	must(t, err)
	return sqlDB
}

func systemLayout(id string, parent *string, x, y, width, height float64, placedBy string) FloorLayout {
	var parentType *string
	if parent != nil {
		kind := "system"
		parentType = &kind
	}
	return FloorLayout{
		NodeID: id, NodeType: "system", ParentNodeID: parent, ParentNodeType: parentType,
		PositionX: x, PositionY: y, Width: width, Height: height, Scale: 1, InteriorScale: 1,
		PlacedBy: placedBy,
	}
}

func layoutsByID(t *testing.T, sqlDB *sql.DB) map[string]FloorLayout {
	t.Helper()
	rows, err := GetFloorLayouts(sqlDB, "ws")
	must(t, err)
	byID := map[string]FloorLayout{}
	for _, row := range rows {
		byID[row.NodeID] = row
	}
	return byID
}

func near(a, b float64) bool { return math.Abs(a-b) < 0.01 }

func expectBox(t *testing.T, row FloorLayout, x, y, width, height float64) {
	t.Helper()
	if !near(row.PositionX, x) || !near(row.PositionY, y) || !near(row.Width, width) || !near(row.Height, height) {
		t.Fatalf("%s at (%.2f, %.2f) %.2f x %.2f, want (%.2f, %.2f) %.2f x %.2f",
			row.NodeID, row.PositionX, row.PositionY, row.Width, row.Height, x, y, width, height)
	}
}

func moveRestockToHousehold(t *testing.T, sqlDB *sql.DB) MeaningResult {
	t.Helper()
	household := "household"
	result, err := ApplyMeaningEdits(sqlDB, "ws", MeaningActor{Kind: "agent", Agent: "codex"},
		[]MeaningEdit{{Op: MeaningNest, SystemID: "restock", ParentID: &household}})
	must(t, err)
	return result
}

func TestAMemberLeavingClosesTheGapAmongAutoPlacedMembers(t *testing.T) {
	sqlDB := reflowFixture(t, nil)
	before := layoutsByID(t, sqlDB)

	result := moveRestockToHousehold(t, sqlDB)

	after := layoutsByID(t, sqlDB)
	// Pantry Reminders slides into Restock's place, Pantry Alerts tightens
	// around it, and Household tightens around Pantry Alerts.
	expectBox(t, after["reminders"], 12, 34.8, 244, 278.8)
	expectBox(t, after["alerts"], 12, 34.8, 268, 325.6)
	expectBox(t, after["household"], 600, 150, 292, 372.4)
	if after["reminders"].PlacedBy != PlacedByAuto || after["alerts"].PlacedBy != PlacedByAuto {
		t.Fatalf("a reflow must not claim the rows as hand placed: %#v", after)
	}
	// The live client is sent the same rows a refresh reads.
	sent := map[string]FloorLayout{}
	for _, row := range result.Layouts {
		sent[row.NodeID] = row
	}
	for _, id := range []string{"reminders", "alerts", "household"} {
		expectBox(t, sent[id], after[id].PositionX, after[id].PositionY, after[id].Width, after[id].Height)
	}

	// Undo puts every row back exactly, Restock's included.
	_, err := UndoMeaningEvents(sqlDB, "ws", human, result.Changes[0].EventIDs)
	must(t, err)
	restored := layoutsByID(t, sqlDB)
	for _, id := range []string{"household", "alerts", "restock", "reminders"} {
		was, now := before[id], restored[id]
		expectBox(t, now, was.PositionX, was.PositionY, was.Width, was.Height)
		if stringOf(now.ParentNodeID) != stringOf(was.ParentNodeID) || now.PlacedBy != was.PlacedBy {
			t.Fatalf("%s restored under %q placed by %q, want %q by %q", id,
				stringOf(now.ParentNodeID), now.PlacedBy, stringOf(was.ParentNodeID), was.PlacedBy)
		}
	}
}

func TestHandPlacedMembersNeverMove(t *testing.T) {
	sqlDB := reflowFixture(t, map[string]string{"reminders": PlacedByHand})

	moveRestockToHousehold(t, sqlDB)

	after := layoutsByID(t, sqlDB)
	expectBox(t, after["reminders"], 268.46, 34.8, 244, 278.8)
	// Nothing closed in, so the frame only tightens to what it still holds.
	expectBox(t, after["alerts"], 12, 34.8, 524.46, 325.6)
}

func TestAHandSizedFrameKeepsItsSizeAndStopsTheWalk(t *testing.T) {
	sqlDB := reflowFixture(t, map[string]string{"alerts": PlacedByHand})

	moveRestockToHousehold(t, sqlDB)

	after := layoutsByID(t, sqlDB)
	// Its Ambio-placed member still closes the gap...
	expectBox(t, after["reminders"], 12, 34.8, 244, 278.8)
	// ...but the frame you sized, and everything above it, stay.
	expectBox(t, after["alerts"], 12, 34.8, 524.46, 325.6)
	expectBox(t, after["household"], 600, 150, 548.46, 653.7)
}

func TestADragOutClosesTheGapAndReturnsTheRowsForUndo(t *testing.T) {
	sqlDB := reflowFixture(t, nil)
	household := "household"
	moved := systemLayout("restock", &household, 12, 372.4, 244.46, 278.8, PlacedByHand)

	result, err := ApplyFloorLayoutBatch(sqlDB, "ws", []FloorLayout{moved})
	must(t, err)

	after := layoutsByID(t, sqlDB)
	expectBox(t, after["reminders"], 12, 34.8, 244, 278.8)
	expectBox(t, after["alerts"], 12, 34.8, 268, 325.6)
	expectBox(t, after["restock"], 12, 372.4, 244.46, 278.8)
	before := map[string]FloorLayout{}
	for _, row := range result.ReflowedBefore {
		before[row.NodeID] = row
	}
	expectBox(t, before["reminders"], 268.46, 34.8, 244, 278.8)
	expectBox(t, before["alerts"], 12, 34.8, 524.46, 325.6)
	if _, ok := before["restock"]; ok {
		t.Fatal("the dragged row is the writer's own; ReflowedBefore lists only what the reflow moved")
	}

	// The writer's Undo saves the dragged row and these rows as they were.
	undo := []FloorLayout{systemLayout("restock", strPtr("alerts"), 12, 34.8, 244.46, 278.8, PlacedByAuto)}
	undo = append(undo, result.ReflowedBefore...)
	_, err = ApplyFloorLayoutBatch(sqlDB, "ws", undo)
	must(t, err)
	restored := layoutsByID(t, sqlDB)
	expectBox(t, restored["reminders"], 268.46, 34.8, 244, 278.8)
	expectBox(t, restored["alerts"], 12, 34.8, 524.46, 325.6)
}

func TestMembersCloseUpInReadingOrder(t *testing.T) {
	alerts := "alerts"
	kind := "system"
	row := func(id string, x, y float64) FloorLayout {
		return FloorLayout{NodeID: id, NodeType: "file", ParentNodeID: &alerts, ParentNodeType: &kind,
			PositionX: x, PositionY: y, Width: 100, Height: 50, Scale: 1, InteriorScale: 1, PlacedBy: PlacedByAuto}
	}
	// A B
	// C D   and B leaves: C takes B's place and D takes C's, as text reflows.
	rows := map[string]FloorLayout{
		"file:a": row("a", 12, 40), "file:c": row("c", 12, 102), "file:d": row("d", 124, 102),
	}
	closeUpFrom(rows, "system:alerts", []footprint{{124, 40, 100, 50}}, func(changed FloorLayout) {
		rows[layoutKey(changed.NodeType, changed.NodeID)] = changed
	})
	expectBox(t, rows["file:a"], 12, 40, 100, 50)
	expectBox(t, rows["file:c"], 124, 40, 100, 50)
	expectBox(t, rows["file:d"], 12, 102, 100, 50)
}

func TestARowThatDoesNotSayWhoPlacedItIsHandPlaced(t *testing.T) {
	sqlDB := reflowFixture(t, map[string]string{"reminders": ""})
	if got := layoutsByID(t, sqlDB)["reminders"].PlacedBy; got != PlacedByHand {
		t.Fatalf("placedBy = %q, want hand", got)
	}
	if _, err := ApplyFloorLayoutBatch(sqlDB, "ws", []FloorLayout{
		systemLayout("reminders", strPtr("alerts"), 1, 1, 10, 10, "machine"),
	}); err == nil {
		t.Fatal("an unknown placedBy was accepted")
	}
}
