package db

import "testing"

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
	colors := draftRootColors(systems)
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
