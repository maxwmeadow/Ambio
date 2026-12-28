package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"ambio.local/archd/internal/db"
)

// Clashes about where a file belongs are settled by saying where it belongs,
// however that is said: an agent that placed four files exactly where the
// branch had them was still being asked about them.

func fileClash(t *testing.T) (branchMapFixture, string) {
	t.Helper()
	f := newBranchMapFixture(t)
	editMap(t, f.server, "", auditHuman,
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "north", Name: "North"},
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "south", Name: "South", ParentID: &f.platform},
		db.MeaningEdit{Op: db.MeaningCreate, SystemID: "west", Name: "West"})
	file := func(cwd string) string {
		return branchQuery(t, f.server, cwd, `SELECT id FROM files WHERE rel_path = 'api.go'`)[0]["id"].(string)
	}
	editMap(t, f.server, f.agent, auditAgent, db.MeaningEdit{Op: db.MeaningAssign, SystemID: "north", FileIDs: []string{file(f.agent)}})
	api := file("")
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningAssign, SystemID: "south", FileIDs: []string{api}})
	result, err := f.server.mergeBranchMap(mustDB(t, f.server), "ws", "agent", "main")
	if err != nil || result.Conflicts != 1 {
		t.Fatalf("expected one clash about the file, got %+v %v", result, err)
	}
	if clash := auditConflict(t, f.server); clash["subject"] != "file" || clash["ours"] != "in South" || clash["theirs"] != "in North" ||
		clash["oursId"] != "south" || clash["theirsId"] != "north" {
		t.Fatalf("clash = %#v", clash)
	}
	return f, api
}

func TestPlacingAFileSettlesItsClash(t *testing.T) {
	for name, system := range map[string]string{"where the branch had it": "north", "where it already is": "south", "somewhere else": "west"} {
		t.Run(name, func(t *testing.T) {
			f, api := fileClash(t)
			editMap(t, f.server, "", auditAgent, db.MeaningEdit{Op: db.MeaningAssign, SystemID: system, FileIDs: []string{api}})
			if left := branchMapsView(t, f.server)["conflicts"].([]any); len(left) != 0 {
				t.Fatalf("still asking: %#v", left)
			}
		})
	}
}

func TestAClashWhoseSidesAgreeIsSettled(t *testing.T) {
	f, api := fileClash(t)
	// Changed without passing through the edit route, as clashes left by
	// earlier versions were.
	if _, err := db.ApplyMeaningEdits(mustDB(t, f.server), "ws", auditAgent, []db.MeaningEdit{{Op: db.MeaningAssign, SystemID: "north", FileIDs: []string{api}}}); err != nil {
		t.Fatal(err)
	}
	if left := branchMapsView(t, f.server)["conflicts"].([]any); len(left) != 0 {
		t.Fatalf("still asking: %#v", left)
	}
}

func TestRemovingASystemDoesNotAnswerForItsFiles(t *testing.T) {
	f, _ := fileClash(t)
	editMap(t, f.server, "", auditHuman, db.MeaningEdit{Op: db.MeaningUngroup, SystemID: "south"})
	if clash := auditConflict(t, f.server); clash["ours"] != "in Platform" {
		t.Fatalf("clash = %#v", clash)
	}
}

func TestSettlingSeveralClashesIsOneUndoableEdit(t *testing.T) {
	f, _ := fileClash(t)
	d := mustDB(t, f.server)
	// A second clash, about a system.
	if err := db.SaveBranchMapConflicts(d, "ws", "main", "agent", []db.BranchMapConflict{{Key: "s/west/name", Base: "West", Ours: "West", Theirs: "Far West"}}); err != nil {
		t.Fatal(err)
	}
	maps, err := db.GetBranchMaps(d, "ws")
	if err != nil {
		t.Fatal(err)
	}
	row := maps["agent"]
	row.Layer["s/west/name"] = db.LayerEntry{From: "West", To: "Far West"}
	if err := db.SaveBranchMap(d, row); err != nil {
		t.Fatal(err)
	}
	choices := []map[string]any{}
	for _, raw := range branchMapsView(t, f.server)["conflicts"].([]any) {
		group := raw.(map[string]any)
		choices = append(choices, map[string]any{"keys": group["keys"], "revision": group["revision"], "choice": "theirs"})
	}
	if len(choices) != 2 {
		t.Fatalf("choices = %#v", choices)
	}
	response := postBranchJSON(t, f.server.handleBranchMapResolve, "/api/branch-maps/resolve", map[string]any{
		"workspaceId": "ws", "into": "main", "actor": auditAgent, "choices": choices,
	})
	if response.Code != http.StatusOK {
		t.Fatalf("resolve: %d %s", response.Code, response.Body.String())
	}
	var result branchMergeResult
	if err := json.Unmarshal(response.Body.Bytes(), &result); err != nil {
		t.Fatal(err)
	}
	placed := func() string {
		rows := branchQuery(t, f.server, "", `SELECT s.name FROM files f JOIN systems s ON s.id = f.system_id WHERE f.rel_path = 'api.go'`)
		return rows[0]["name"].(string)
	}
	if placed() != "North" || liveSystemName(t, f.server, "west") != "Far West" || len(result.EventIDs) != 2 {
		t.Fatalf("file in %q, west named %q, %+v", placed(), liveSystemName(t, f.server, "west"), result)
	}
	if left := branchMapsView(t, f.server)["conflicts"].([]any); len(left) != 0 {
		t.Fatalf("still asking: %#v", left)
	}
	response = postBranchJSON(t, f.server.handleArchitectureUndo, "/api/architecture/undo", map[string]any{
		"workspaceId": "ws", "actor": auditHuman, "eventIds": result.EventIDs,
	})
	if response.Code != http.StatusOK || placed() != "South" || liveSystemName(t, f.server, "west") != "West" {
		t.Fatalf("undo: %d %s, file in %q", response.Code, response.Body.String(), placed())
	}
}
