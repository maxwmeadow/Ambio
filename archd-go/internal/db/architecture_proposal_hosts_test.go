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
		{ID: "docker", WorkspaceID: "ws", Name: "Docker", Category: "platform", Provider: "docker", Service: "docker/docker", Status: "proposed"},
		{ID: "vercel", WorkspaceID: "ws", Name: "Vercel", Category: "platform", Provider: "vercel", Service: "vercel/vercel", Status: "proposed"},
		{ID: "pg", WorkspaceID: "ws", Name: "PostgreSQL", Category: "database", Provider: "generic", Status: "proposed"},
		{ID: "gateway", WorkspaceID: "ws", Name: "Amazon API Gateway", Category: "platform", Subtype: "gateway", Provider: "aws", Service: "aws/api-gateway", Status: "proposed"},
	} {
		node := node
		if err := UpsertInfraNode(database, &node); err != nil {
			t.Fatal(err)
		}
	}
	// A gateway routes to a host and runs nothing: it is refused, and not offered.
	gatewayDraft, err := BeginArchitectureProposalDraft(database, "ws", "Map onto a gateway")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := AddArchitectureProposalDraftChunk(database, gatewayDraft.ID, "ws", "bad", []DraftSystem{{SystemKey: "api", Name: "API", Files: []string{"api/main.go"}, Host: "gateway"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := CommitArchitectureProposalDraft(database, gatewayDraft.ID, "ws"); err == nil || !strings.Contains(err.Error(), "Docker (docker)") || strings.Contains(err.Error(), "API Gateway (") {
		t.Fatalf("a gateway accepted or offered as a host: %v", err)
	}
	// Railway deploys the api folder through the Docker container.
	if err := UpsertInfraContent(database, &InfraContent{WorkspaceID: "ws", InfraID: "railway", Kind: "hosts", Name: "api via docker", Detail: []byte(`{"dir":"api","via":"docker/docker"}`), Source: "parser"}); err != nil {
		t.Fatal(err)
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
	// The reviewer drops Web into the Vercel frame.
	vercel := "vercel"
	if _, err := ApplyArchitectureProposalLayouts(database, proposal.ID, "ws", proposal.CurrentRevision, []ArchitectureProposalLayout{{NodeType: "system", NodeKey: "web", ParentRefType: "scope", Width: 300, Height: 200, Scale: 1, InteriorScale: 1, HostRefID: &vercel}}); err != nil {
		t.Fatal(err)
	}
	finalized, err := FinalizeArchitectureProposal(database, proposal.ID, "ws", proposal.CurrentRevision, "max")
	if err != nil {
		t.Fatal(err)
	}
	hostOfSystem := map[string]string{}
	for _, system := range finalized.Round.Systems {
		if system.MaterializedSystemID != nil {
			hostOfSystem[*system.MaterializedSystemID] = map[string]string{"api": "docker", "web": "vercel"}[system.SystemKey]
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
			if hostOfSystem[dep.Src] != dep.Dst || dep.Evidence == nil || *dep.Evidence != MappingHostingEvidence {
				t.Fatalf("deployment = %#v", dep)
			}
		}
	}
	if deploys != 2 {
		t.Fatalf("deployments = %d, want 2", deploys)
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
	if statuses["docker"] != "confirmed" || statuses["railway"] != "confirmed" || statuses["vercel"] != "confirmed" || statuses["pg"] != "proposed" {
		t.Fatalf("statuses = %#v; the host holding a system and the platform running it are confirmed, nothing else", statuses)
	}
}

// A mapping agent names the hosts it uses; the hosts awaiting review take the
// subtitle when the map is submitted, and a host already decided keeps its own.
func TestMappingLabelsHostsAtSubmission(t *testing.T) {
	database, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	for _, step := range []error{
		UpsertWorkspace(database, Workspace{ID: "ws", Name: "labels"}),
		UpsertRoot(database, Root{ID: "root", WorkspaceID: "ws", Path: t.TempDir(), IsPrimary: true}),
		UpsertFile(database, File{ID: "a", RootID: "root", Path: "a.go", RelPath: "a.go", Language: "go"}),
	} {
		if step != nil {
			t.Fatal(step)
		}
	}
	for _, node := range []InfraNode{
		{ID: "calc", WorkspaceID: "ws", Name: "Kubernetes", Subtitle: "", Category: "platform", Status: "proposed"},
		{ID: "docker", WorkspaceID: "ws", Name: "Docker", Subtitle: "llm-manager", Category: "platform", Status: "confirmed"},
		{ID: "pg", WorkspaceID: "ws", Name: "PostgreSQL", Category: "database", Status: "proposed"},
	} {
		node := node
		if err := UpsertInfraNode(database, &node); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := StartMappingAttempt(database, "ws", "root", "map", "", "hash"); err != nil {
		t.Fatal(err)
	}
	if _, err := LabelMappingDraftHost(database, "ws", "map", "pg", "Orders"); err == nil {
		t.Fatal("a database was labelled as a host")
	}
	if _, err := LabelMappingDraftHost(database, "ws", "map", "calc", "Calculation service"); err != nil {
		t.Fatal(err)
	}
	labels, err := LabelMappingDraftHost(database, "ws", "map", "Docker", "Assistant")
	if err != nil || labels["docker"] != "Assistant" || labels["calc"] != "Calculation service" {
		t.Fatalf("labels = %v, %v; a host may be named instead of given by id", labels, err)
	}
	if _, err := AddArchitectureProposalDraftChunk(database, "map", "ws", "all", []DraftSystem{{SystemKey: "a", Name: "A", Files: []string{"a.go"}, Host: "calc"}}); err != nil {
		t.Fatal(err)
	}
	if _, err := CommitArchitectureProposalDraft(database, "map", "ws"); err != nil {
		t.Fatal(err)
	}
	subtitles := map[string]string{}
	nodes, err := GetInfraNodes(database, "ws")
	if err != nil {
		t.Fatal(err)
	}
	for _, node := range nodes {
		subtitles[node.ID] = node.Subtitle
	}
	if subtitles["calc"] != "Calculation service" || subtitles["docker"] != "llm-manager" {
		t.Fatalf("subtitles = %v", subtitles)
	}
}
