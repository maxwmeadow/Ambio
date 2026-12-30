package db

import (
	"database/sql"
	"testing"
)

func TestMappedRootSystemsEachGetAColor(t *testing.T) {
	database, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := UpsertWorkspace(database, Workspace{ID: "ws", Name: "colors"}); err != nil {
		t.Fatal(err)
	}
	if err := UpsertRoot(database, Root{ID: "root", WorkspaceID: "ws", Path: t.TempDir(), IsPrimary: true}); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"a.go", "b.go", "c.go", "d.go"} {
		if err := UpsertFile(database, File{ID: file, RootID: "root", Path: file, RelPath: file, Language: "go"}); err != nil {
			t.Fatal(err)
		}
	}
	draft, err := BeginArchitectureProposalDraft(database, "ws", "Three roots")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := AddArchitectureProposalDraftChunk(database, draft.ID, "ws", "bad", []DraftSystem{{SystemKey: "x", Name: "X", Color: "teal"}}); err == nil {
		t.Fatal("a color that is not hex should be refused")
	}
	systems := []DraftSystem{
		{SystemKey: "api", Name: "API", Files: []string{"a.go"}},
		{SystemKey: "web", Name: "Web", Color: "#3B6EA5", Files: []string{"b.go"}},
		{SystemKey: "jobs", Name: "Jobs", Files: []string{"c.go"}},
		{SystemKey: "routes", Name: "Routes", ParentKey: "api", Files: []string{"d.go"}},
	}
	if _, err := AddArchitectureProposalDraftChunk(database, draft.ID, "ws", "all", systems); err != nil {
		t.Fatal(err)
	}
	proposal, err := CommitArchitectureProposalDraft(database, draft.ID, "ws")
	if err != nil {
		t.Fatal(err)
	}
	colors := map[string]string{}
	for _, system := range proposal.Round.Systems {
		colors[system.SystemKey] = system.Color
	}
	// The agent's own choice stands; the others take the next unused swatch.
	if colors["web"] != "#3b6ea5" || colors["api"] != "#3c7d76" || colors["jobs"] != "#5a7d4f" || colors["routes"] != "" {
		t.Fatalf("proposed colors = %#v", colors)
	}

	for _, key := range []string{"api", "routes"} {
		if _, err := DecideArchitectureProposalSystem(database, proposal.ID, "ws", key, proposal.CurrentRevision, ArchitectureProposalDecision{Decision: ProposalDecisionApproved, DecidedBy: "user"}); err != nil {
			t.Fatal(err)
		}
	}
	live, err := GetSystems(database, "ws")
	if err != nil {
		t.Fatal(err)
	}
	byName := map[string]*string{}
	for _, system := range live {
		byName[system.Name] = system.Color
	}
	if byName["API"] == nil || *byName["API"] != "#3c7d76" {
		t.Fatalf("approved root lost its color: %#v", byName["API"])
	}
	if byName["Routes"] != nil {
		t.Fatalf("a child should inherit its root's color, not store one: %q", *byName["Routes"])
	}
}

func TestRootColorsCycleOnceEverySwatchIsTaken(t *testing.T) {
	var systems []DraftSystem
	for i := 0; i < len(RootSystemColors)+2; i++ {
		systems = append(systems, DraftSystem{SystemKey: string(rune('a' + i))})
	}
	colors := draftRootColors(systems, map[string]int{})
	seen := map[string]bool{}
	for i := 0; i < len(RootSystemColors); i++ {
		seen[colors[systems[i].SystemKey]] = true
	}
	if len(seen) != len(RootSystemColors) {
		t.Fatalf("first %d roots should all differ: %#v", len(RootSystemColors), colors)
	}
	if colors[systems[len(RootSystemColors)].SystemKey] != RootSystemColors[0] {
		t.Fatalf("colors should cycle: %#v", colors)
	}
}

func colorMap(t *testing.T) *sql.DB {
	t.Helper()
	database, err := Open(t.TempDir())
	must(t, err)
	t.Cleanup(func() { _ = database.Close() })
	must(t, UpsertWorkspace(database, Workspace{ID: "ws", Name: "colors"}))
	must(t, UpsertRoot(database, Root{ID: "root", WorkspaceID: "ws", Path: t.TempDir(), IsPrimary: true}))
	return database
}

func colorsOf(t *testing.T, database *sql.DB) map[string]string {
	t.Helper()
	systems, err := GetSystems(database, "ws")
	must(t, err)
	colors := map[string]string{}
	for _, system := range systems {
		colors[system.ID] = stringOf(system.Color)
	}
	return colors
}

func TestNewSystemsAreGivenAColor(t *testing.T) {
	database := colorMap(t)
	person, agent := MeaningActor{Kind: "human"}, MeaningActor{Kind: "agent", Agent: "codex"}
	must(t, UpsertSystem(database, System{ID: "frame", WorkspaceID: "ws", Name: "Api", Source: "repository", Kind: "repository"}))
	frame, root, chosen := "frame", "a", "#112233"
	_, err := ApplyMeaningEdits(database, "ws", person, []MeaningEdit{
		{Op: MeaningCreate, SystemID: "a", Name: "A"},
		{Op: MeaningCreate, SystemID: "own", Name: "Own", Color: &chosen},
	})
	must(t, err)
	_, err = ApplyMeaningEdits(database, "ws", agent, []MeaningEdit{
		{Op: MeaningCreate, SystemID: "b", Name: "B"},
		{Op: MeaningCreate, SystemID: "child", Name: "Child", ParentID: &root},
		{Op: MeaningCreate, SystemID: "framed", Name: "Framed", ParentID: &frame},
	})
	must(t, err)
	colors := colorsOf(t, database)
	want := map[string]string{
		"frame": "", "a": RootSystemColors[0], "own": chosen, "b": RootSystemColors[1],
		"child": "", "framed": RootSystemColors[2],
	}
	for id, color := range want {
		if colors[id] != color {
			t.Errorf("%s = %q, want %q", id, colors[id], color)
		}
	}
}

func TestASystemMovedToTheTopIsGivenAColorAndUndoTakesItBack(t *testing.T) {
	for _, op := range []string{MeaningNest, MeaningUngroup} {
		t.Run(op, func(t *testing.T) {
			database := colorMap(t)
			person, parent := MeaningActor{Kind: "human"}, "a"
			_, err := ApplyMeaningEdits(database, "ws", person, []MeaningEdit{
				{Op: MeaningCreate, SystemID: "a", Name: "A"},
				{Op: MeaningCreate, SystemID: "child", Name: "Child", ParentID: &parent},
			})
			must(t, err)
			edit := MeaningEdit{Op: op, SystemID: "child"}
			if op == MeaningUngroup {
				edit.SystemID = "a"
			}
			moved, err := ApplyMeaningEdits(database, "ws", person, []MeaningEdit{edit})
			must(t, err)
			if got := colorsOf(t, database)["child"]; got == "" {
				t.Fatal("the system that left its colored parent has no color")
			}
			_, err = UndoMeaningEvents(database, "ws", person, moved.Changes[0].EventIDs)
			must(t, err)
			colors := colorsOf(t, database)
			if colors["child"] != "" || colors["a"] != RootSystemColors[0] {
				t.Fatalf("undo left %#v", colors)
			}
		})
	}
}

func TestUpgradeColorsASystemTheSameOnEveryBranch(t *testing.T) {
	database := colorMap(t)
	for _, id := range []string{"shared", "feature"} {
		must(t, UpsertSystem(database, System{ID: id, WorkspaceID: "ws", Name: id, Source: "agent"}))
	}
	parent := "shared"
	must(t, UpsertSystem(database, System{ID: "child", WorkspaceID: "ws", Name: "child", Source: "agent", ParentID: &parent, Depth: 1}))
	layer := func(id, parent string) MapLayer {
		entries := MapLayer{mapSystemKey(id, "exists"): {To: "1"}, mapSystemKey(id, "name"): {To: id}, mapSystemKey(id, "source"): {To: "agent"}}
		if parent != "" {
			entries[mapSystemKey(id, "parent")] = LayerEntry{To: parent}
		}
		return entries
	}
	main := layer("shared", "")
	for key, entry := range layer("child", "shared") {
		main[key] = entry
	}
	feature := layer("feature", "")
	// This branch moved the child out, so there it needs its own.
	feature[mapSystemKey("child", "parent")] = LayerEntry{From: "shared"}
	must(t, SaveBranchMap(database, BranchMap{WorkspaceID: "ws", Branch: "main", Layer: main}))
	must(t, SaveBranchMap(database, BranchMap{WorkspaceID: "ws", Branch: "feature", Parent: "main", Layer: feature}))

	_, err := database.Exec("PRAGMA user_version = 26")
	must(t, err)
	must(t, colorUncoloredSystems(database))
	live := colorsOf(t, database)
	branches, err := GetBranchMaps(database, "ws")
	must(t, err)
	onMain, onFeature := ResolveBranchMap(branches, "main"), ResolveBranchMap(branches, "feature")
	if live["shared"] == "" || live["feature"] == "" || live["shared"] == live["feature"] || live["child"] != "" {
		t.Fatalf("live colors = %#v", live)
	}
	if onMain[mapSystemKey("shared", "color")] != live["shared"] || onFeature[mapSystemKey("shared", "color")] != live["shared"] ||
		onFeature[mapSystemKey("feature", "color")] != live["feature"] {
		t.Fatalf("branches differ from the live map: %#v %#v", onMain, onFeature)
	}
	if _, own := branches["feature"].Layer[mapSystemKey("shared", "color")]; own {
		t.Fatal("the branch should take the shared system's color from its parent")
	}
	if onMain[mapSystemKey("child", "color")] != "" || onFeature[mapSystemKey("child", "color")] == "" {
		t.Fatal("only the branch that moved the child out should color it")
	}

	// Once upgraded, a color a person clears stays clear.
	_, err = database.Exec("UPDATE systems SET color=NULL WHERE id='shared'; PRAGMA user_version = 27")
	must(t, err)
	must(t, colorUncoloredSystems(database))
	if colorsOf(t, database)["shared"] != "" {
		t.Fatal("a cleared color came back")
	}
}

func TestMergedBranchKeepsItsColors(t *testing.T) {
	database := colorMap(t)
	must(t, UpsertSystem(database, System{ID: "old", WorkspaceID: "ws", Name: "Old", Source: "user", Color: &RootSystemColors[0]}))
	before, _, err := ReadLiveMap(database, "ws", "root")
	must(t, err)
	after := before.clone()
	after.set(mapSystemKey("old", "color"), "#abcdef")
	for field, value := range map[string]string{"exists": "1", "name": "New", "source": "agent"} {
		after.set(mapSystemKey("new", field), value) // its color was cleared on the branch
	}
	changes := MapLayer{}
	for key, value := range after {
		if before[key] != value {
			changes[key] = LayerEntry{From: before[key], To: value}
		}
	}
	edits, _ := MapChangesToEdits(changes, before, after, nil)
	_, err = ApplyMeaningEdits(database, "ws", MeaningActor{Kind: "human"}, edits)
	must(t, err)
	if colors := colorsOf(t, database); colors["old"] != "#abcdef" || colors["new"] != "" {
		t.Fatalf("merged colors = %#v", colors)
	}
}
