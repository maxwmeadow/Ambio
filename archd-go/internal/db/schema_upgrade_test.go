package db

import (
	"database/sql"
	"encoding/json"
	"os"
	"path/filepath"
	"testing"
)

// A map written by any earlier Ambio opens with this one: the data survives
// and today's features work on it. The fixtures were written by the older
// versions' own code (testdata/schemagen).
func TestMapsFromEarlierSchemasUpgrade(t *testing.T) {
	for _, fixture := range []string{"schema-v0.sql", "schema-v1.sql", "schema-v2.sql", "schema-v4.sql", "schema-v5.sql", "schema-v6.sql", "schema-v7.sql", "schema-v8.sql", "schema-v9.sql", "schema-v10.sql", "schema-v11.sql", "schema-v12.sql", "schema-v13.sql", "schema-v14.sql", "schema-v15.sql", "schema-v15-hosts.sql", "schema-v17.sql", "schema-v18.sql", "schema-v19.sql", "schema-v20.sql", "schema-v21.sql", "schema-v22.sql", "schema-v23.sql", "schema-v24.sql", "schema-v25.sql", "schema-v26.sql"} {
		t.Run(fixture, func(t *testing.T) {
			dir := t.TempDir()
			script, err := os.ReadFile(filepath.Join("testdata", fixture))
			if err != nil {
				t.Fatal(err)
			}
			raw, err := sql.Open("sqlite3", filepath.Join(dir, "ambio.db"))
			if err != nil {
				t.Fatal(err)
			}
			if _, err := raw.Exec(string(script)); err != nil {
				t.Fatalf("replay %s: %v", fixture, err)
			}
			_ = raw.Close()

			sqlDB, err := Open(dir)
			if err != nil {
				t.Fatalf("open %s: %v", fixture, err)
			}
			t.Cleanup(func() { _ = sqlDB.Close() })
			var version int
			must(t, sqlDB.QueryRow(`PRAGMA user_version`).Scan(&version))
			if version != SchemaVersion {
				t.Fatalf("upgraded to v%d, want v%d", version, SchemaVersion)
			}

			if fixture == "schema-v11.sql" {
				note, err := GetAnnotation(sqlDB, "ws", "legacy-note")
				must(t, err)
				if note == nil || note.Body != "Keep this explanation" || note.Author != "agent" || note.Revision != 1 || note.Width != 260 || *note.PositionX != 12 {
					t.Fatalf("legacy note lost: %#v", note)
				}
				note.Body = "Edited after upgrade"
				note.UpdatedBy = "user"
				must(t, UpdateAnnotation(sqlDB, note, 1))
			}
			if fixture == "schema-v12.sql" {
				note, err := GetAnnotation(sqlDB, "ws", "v12-note")
				must(t, err)
				if note == nil || note.Layout == nil || note.Layout.NodeType != "note" || note.Layout.PositionX != 52 || note.Body != "Existing sticky note" {
					t.Fatalf("native note upgrade lost data: %#v", note)
				}
			}
			// What the older Ambio wrote is still there.
			systems, err := GetSystems(sqlDB, "ws")
			must(t, err)
			files, err := GetFiles(sqlDB, "ws")
			must(t, err)
			deps, err := GetDependencies(sqlDB, "ws")
			must(t, err)
			elements, err := GetSheetElements(sqlDB, "sheet")
			must(t, err)
			message, err := GetCanvasMessage(sqlDB, "order")
			must(t, err)
			events, err := GetStructuralEvents(sqlDB, "ws", 0)
			must(t, err)
			// A request from before conversations is a conversation of one.
			if message != nil && message.ThreadID != message.ID {
				t.Fatalf("upgraded message thread = %q, want its own id %q", message.ThreadID, message.ID)
			}
			if len(systems) != 1 || systems[0].ID != "orders" || len(files) != 2 || len(deps) != 1 || len(elements) != 1 || message == nil || len(events) != 1 {
				t.Fatalf("data lost: %d systems, %d files, %d deps, %d elements, message %v, %d events",
					len(systems), len(files), len(deps), len(elements), message != nil, len(events))
			}

			stripe, err := GetFileByRelPath(sqlDB, "root", "src/payments/stripe.ts")
			must(t, err)
			if stripe == nil || stripe.SystemID != nil {
				t.Fatalf("file should survive with its guessed membership cleared: %#v", stripe)
			}

			// And today's features work on it.
			_, err = ApplyMeaningEdits(sqlDB, "ws", MeaningActor{Kind: "human"}, []MeaningEdit{
				{Op: MeaningAssign, FileIDs: []string{"stripe"}, SystemID: "orders"},
			})
			must(t, err)
			_, err = CodeFit(sqlDB, "ws", []string{"cart"})
			must(t, err)
			_, err = ProposeSheetRemoval(sqlDB, "ws", "sheet", "stripe", "user")
			must(t, err)
			must(t, SaveWorkOrderCodeChecks(sqlDB, "order", []CodeFitFinding{{Kind: CodeFitFolder, FileID: "cart", SystemID: "orders"}}))
			if _, err := CompareSheetStructure(sqlDB, "ws", "sheet"); err != nil {
				t.Fatalf("compare on an upgraded map: %v", err)
			}

			// Opening again is a no-op.
			_ = sqlDB.Close()
			reopened, err := Open(dir)
			if err != nil {
				t.Fatalf("reopen: %v", err)
			}
			_ = reopened.Close()
		})
	}
}

func TestUpgradeRetiresGuessesButKeepsAuthoredChildrenAndRepositoryFrames(t *testing.T) {
	dir := t.TempDir()
	fixture, err := os.ReadFile(filepath.Join("testdata", "schema-v19.sql"))
	must(t, err)
	raw, err := sql.Open("sqlite3", filepath.Join(dir, "ambio.db"))
	must(t, err)
	_, err = raw.Exec(string(fixture))
	must(t, err)
	_, err = raw.Exec(`
		INSERT INTO systems (id,workspace_id,name,parent_id,source,kind,depth,created_at,updated_at) VALUES
		  ('web','ws','Web',NULL,'cluster','repository',0,1,1),
		  ('guessed','ws','Network','web','directory','',1,1,1),
		  ('guessed-sibling','ws','Requests','web','cluster','',1,1,1),
		  ('authored','ws','Requests','guessed','agent','',2,1,1);
		INSERT INTO files (id,root_id,path,rel_path,language,system_id,indexed_at) VALUES
		  ('server','root','/fixture/shop/server.ts','server.ts','typescript','authored',1),
		  ('readme','root','/fixture/shop/other.ts','other.ts','typescript','web',1);
		INSERT INTO floor_layouts (workspace_id,node_id,node_type,parent_node_id,parent_node_type,containment_kind,position_x,width,height,updated_at,placed_by) VALUES
		  ('ws','stripe','file','payments','system','part_of',25,300,140,1,'auto'),
		  ('ws','readme','file',NULL,NULL,'root',73,300,140,1,'hand'),
		  ('ws','web','system',NULL,NULL,'root',42,300,140,1,'hand');
	`)
	must(t, err)
	must(t, raw.Close())

	database, err := Open(dir)
	must(t, err)
	defer database.Close()
	systems, err := GetSystems(database, "ws")
	must(t, err)
	byID := make(map[string]System, len(systems))
	for _, system := range systems {
		byID[system.ID] = system
	}
	frame, child := byID["web"], byID["authored"]
	if len(byID) != 3 || frame.Kind != "repository" || frame.Source != "repository" ||
		child.ParentID == nil || *child.ParentID != frame.ID || child.Depth != 1 || child.Source != "agent" || child.Name != "Requests" {
		t.Fatalf("upgrade changed surviving systems: %#v", systems)
	}
	for _, id := range []string{"stripe", "readme"} {
		file, err := GetFileByID(database, id)
		must(t, err)
		if file == nil || file.SystemID != nil {
			t.Fatalf("guessed membership for %s survived: %#v", id, file)
		}
	}
	server, err := GetFileByID(database, "server")
	must(t, err)
	if server == nil || server.SystemID == nil || *server.SystemID != child.ID {
		t.Fatalf("authored membership did not survive: %#v", server)
	}
	layouts, err := GetFloorLayouts(database, "ws")
	must(t, err)
	if len(layouts) != 2 {
		t.Fatalf("expected only the hand placements: %#v", layouts)
	}
	for _, layout := range layouts {
		if layout.PlacedBy != "hand" || layout.ContainmentKind != "root" {
			t.Fatalf("unexpected retained layout: %#v", layout)
		}
	}
	dependencies, err := GetDependencies(database, "ws")
	must(t, err)
	if len(dependencies) != 1 || dependencies[0].Src != "cart" || dependencies[0].Dst != "stripe" {
		t.Fatalf("source evidence changed: %#v", dependencies)
	}
	_, err = ApplyMeaningEdits(database, "ws", MeaningActor{Kind: "agent", Agent: "test-agent"},
		[]MeaningEdit{{Op: MeaningAssign, FileIDs: []string{"stripe"}, SystemID: "payments"}})
	if err == nil {
		t.Fatal("retired guesses must no longer be assignment targets")
	}
}

func TestUpgradeRetiresGuessesInSavedBranchMaps(t *testing.T) {
	dir := t.TempDir()
	fixture, err := os.ReadFile(filepath.Join("testdata", "schema-v20.sql"))
	must(t, err)
	raw, err := sql.Open("sqlite3", filepath.Join(dir, "ambio.db"))
	must(t, err)
	_, err = raw.Exec(string(fixture))
	must(t, err)
	main := BranchMap{WorkspaceID: "ws", Branch: "main", Layer: MapLayer{
		mapSystemKey("orders", "exists"):     {To: "1"},
		mapSystemKey("orders", "name"):       {To: "Orders"},
		mapSystemKey("orders", "source"):     {To: "user"},
		mapSystemKey("payments", "exists"):   {To: "1"},
		mapSystemKey("payments", "name"):     {To: "Payments"},
		mapSystemKey("payments", "source"):   {To: "cluster"},
		mapFileKey("src/payments/stripe.ts"): {To: "payments"},
	}}
	topic := BranchMap{WorkspaceID: "ws", Branch: "feature", Parent: "main", Layer: MapLayer{
		mapSystemKey("payments", "source"): {From: "cluster", To: "agent"},
		mapSystemKey("orders", "name"):     {From: "Original orders", To: "Checkout"},
	}}
	// Seed the v20 table as it existed before branch origins were added.
	for _, row := range []BranchMap{main, topic} {
		layer, err := json.Marshal(row.Layer)
		must(t, err)
		_, err = raw.Exec(`INSERT INTO branch_maps
			(workspace_id, branch, parent, layer_json, created_at, updated_at)
			VALUES (?, ?, ?, ?, 1, 1)`, row.WorkspaceID, row.Branch, row.Parent, string(layer))
		must(t, err)
	}
	must(t, SaveBranchMapState(raw, BranchMapState{
		WorkspaceID: "ws", LiveBranch: "main", RootBranch: "main",
		Pending: map[string]string{"src/payments/stripe.ts": "payments"},
	}))
	must(t, raw.Close())

	database, err := Open(dir)
	must(t, err)
	defer database.Close()
	maps, err := GetBranchMaps(database, "ws")
	must(t, err)
	base, feature := ResolveBranchMap(maps, "main"), ResolveBranchMap(maps, "feature")
	fileKey := mapFileKey("src/payments/stripe.ts")
	if base.has("payments") || MapFileSystem(base[fileKey]) != "" {
		t.Fatalf("old guess survived on main: %#v", base)
	}
	if feature.Name("payments") != "Payments" || feature[fileKey] != "payments" || feature[mapSystemKey("payments", "source")] != "agent" {
		t.Fatalf("feature lost authored work on an older group: %#v", feature)
	}
	if got := maps["feature"].Layer[mapSystemKey("orders", "name")]; !got.Equal(topic.Layer[mapSystemKey("orders", "name")]) {
		t.Fatalf("upgrade changed an unrelated merge base: %#v", got)
	}
	state, err := GetBranchMapState(database, "ws")
	must(t, err)
	if len(state.Pending) != 0 {
		t.Fatalf("pending assignment would restore a guess: %#v", state.Pending)
	}
}

func TestUpgradeTurnsProposeModeIntoPlanFlag(t *testing.T) {
	dir := t.TempDir()
	fixture, err := os.ReadFile(filepath.Join("testdata", "schema-v22.sql"))
	must(t, err)
	raw, err := sql.Open("sqlite3", filepath.Join(dir, "ambio.db"))
	must(t, err)
	_, err = raw.Exec(string(fixture))
	must(t, err)
	_, err = raw.Exec(`INSERT INTO canvas_outbox(id,workspace_id,note,status,created_at,thread_id,mode) VALUES
		('planned','ws','Plan it','queued',1,'planned','propose'),
		('asked','ws','Old question','queued',2,'asked','ask')`)
	must(t, err)
	must(t, raw.Close())

	database, err := Open(dir)
	must(t, err)
	defer database.Close()
	var modeColumns int
	must(t, database.QueryRow(`SELECT count(*) FROM pragma_table_info('canvas_outbox') WHERE name='mode'`).Scan(&modeColumns))
	if modeColumns != 0 {
		t.Fatal("the mode column survived the upgrade")
	}
	for id, want := range map[string]bool{"planned": true, "asked": false, "order": false} {
		message, err := GetCanvasMessage(database, id)
		must(t, err)
		if message.Plan != want {
			t.Fatalf("%s plan = %v, want %v", id, message.Plan, want)
		}
	}
}
