package db

import (
	"strings"
	"testing"
)

// A mapping places top-level systems on the project's hosts; Finish Review
// confirms the host and records that the system deploys to it, which is what
// puts the system inside the host's frame on the Floor.
func TestMappingPlacesSystemsOnHosts(t *testing.T) {
	database, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := UpsertWorkspace(database, Workspace{ID: "ws", Name: "hosts"}); err != nil {
		t.Fatal(err)
	}
	if err := UpsertRoot(database, Root{ID: "root", WorkspaceID: "ws", Path: t.TempDir(), IsPrimary: true}); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"api/main.go", "api/db.go", "web/app.ts"} {
		if err := UpsertFile(database, File{ID: file, RootID: "root", Path: file, RelPath: file, Language: "go"}); err != nil {
			t.Fatal(err)
		}
	}
	for _, node := range []InfraNode{
		{ID: "railway", WorkspaceID: "ws", Name: "Railway", Category: "platform", Provider: "railway", Status: "proposed"},
		{ID: "docker", WorkspaceID: "ws", Name: "Docker", Category: "platform", Provider: "docker", Status: "proposed"},
		{ID: "pg", WorkspaceID: "ws", Name: "PostgreSQL", Category: "database", Provider: "generic", Status: "proposed"},
	} {
		node := node
		if err := UpsertInfraNode(database, &node); err != nil {
			t.Fatal(err)
		}
	}
	draft, err := BeginArchitectureProposalDraft(database, "ws", "Map with hosts")
	if err != nil {
		t.Fatal(err)
	}
	// A database is not a host: the agent is told which hosts exist.
	if _, err := AddArchitectureProposalDraftChunk(database, draft.ID, "ws", "bad", []DraftSystem{{SystemKey: "api", Name: "API", Files: []string{"api/main.go"}, Host: "pg"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := CommitArchitectureProposalDraft(database, draft.ID, "ws"); err == nil || !strings.Contains(err.Error(), "Docker (docker)") {
		t.Fatalf("a database accepted as a host: %v", err)
	}

	draft, err = BeginArchitectureProposalDraft(database, "ws", "Map with hosts")
	if err != nil {
		t.Fatal(err)
	}
	systems := []DraftSystem{
		// By name, as an agent often will.
		{SystemKey: "api", Name: "API", Files: []string{"api/main.go"}, Host: "docker"},
		{SystemKey: "store", Name: "Store", ParentKey: "api", Files: []string{"api/db.go"}, Host: "railway"},
		{SystemKey: "web", Name: "Web", Files: []string{"web/app.ts"}},
	}
	systems[0].Host = "Docker"
	if _, err := AddArchitectureProposalDraftChunk(database, draft.ID, "ws", "all", systems); err != nil {
		t.Fatal(err)
	}
	proposal, err := CommitArchitectureProposalDraft(database, draft.ID, "ws")
	if err != nil {
		t.Fatal(err)
	}
	hostOf := map[string]string{}
	for _, system := range proposal.Round.Systems {
		hostOf[system.SystemKey] = system.HostRefID
	}
	if hostOf["api"] != "docker" || hostOf["store"] != "" || hostOf["web"] != "" {
		t.Fatalf("hosts = %#v; a nested system runs where its parent does", hostOf)
	}
	finalized, err := FinalizeArchitectureProposal(database, proposal.ID, "ws", proposal.CurrentRevision, "max")
	if err != nil {
		t.Fatal(err)
	}
	var apiID string
	for _, system := range finalized.Round.Systems {
		if system.SystemKey == "api" && system.MaterializedSystemID != nil {
			apiID = *system.MaterializedSystemID
		}
	}
	deps, err := GetDependencies(database, "ws")
	if err != nil {
		t.Fatal(err)
	}
	deploys := 0
	for _, dep := range deps {
		if dep.DependencyType == "DEPLOYS_TO" {
			deploys++
			if dep.Src != apiID || dep.Dst != "docker" || dep.Evidence == nil || *dep.Evidence != MappingHostingEvidence {
				t.Fatalf("deployment = %#v", dep)
			}
		}
	}
	if deploys != 1 {
		t.Fatalf("deployments = %d, want 1", deploys)
	}
	statuses := map[string]string{}
	rows, err := database.Query(`SELECT id,status FROM infra_nodes WHERE workspace_id='ws'`)
	if err != nil {
		t.Fatal(err)
	}
	for rows.Next() {
		var id, status string
		_ = rows.Scan(&id, &status)
		statuses[id] = status
	}
	rows.Close()
	if statuses["docker"] != "confirmed" || statuses["railway"] != "proposed" || statuses["pg"] != "proposed" {
		t.Fatalf("statuses = %#v; only the host the reviewer saw hold a system is confirmed", statuses)
	}
}
