package db

import (
	"strings"
	"testing"
)

// A site Railway builds and serves from the repository root: the agent put
// only the server on Railway. Status names the rest, and a resend of the
// chunk that changes only hosts places them.
func TestDraftStatusNamesSystemsAHostDeploys(t *testing.T) {
	database, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	if err := UpsertWorkspace(database, Workspace{ID: "ws", Name: "site"}); err != nil {
		t.Fatal(err)
	}
	if err := UpsertRoot(database, Root{ID: "root", WorkspaceID: "ws", Path: t.TempDir(), IsPrimary: true}); err != nil {
		t.Fatal(err)
	}
	for _, file := range []string{"server.js", "src/App.tsx", "src/main.tsx", "src/styles.css", "vite.config.ts", "tests/app.test.ts"} {
		if err := UpsertFile(database, File{ID: file, RootID: "root", Path: file, RelPath: file, Language: "typescript"}); err != nil {
			t.Fatal(err)
		}
	}
	railway := InfraNode{ID: "railway", WorkspaceID: "ws", Name: "Railway", Category: "platform", Provider: "railway", Service: "railway/platform", Status: "proposed"}
	if err := UpsertInfraNode(database, &railway); err != nil {
		t.Fatal(err)
	}
	if err := UpsertInfraContent(database, &InfraContent{WorkspaceID: "ws", InfraID: "railway", Kind: "hosts", Name: "app", Detail: []byte(`{"dir":".","config":"railway.json"}`), Source: "parser"}); err != nil {
		t.Fatal(err)
	}
	draft, err := BeginArchitectureProposalDraft(database, "ws", "Map the site")
	if err != nil {
		t.Fatal(err)
	}
	systems := []DraftSystem{
		{SystemKey: "server", Name: "Static Site Server", Files: []string{"server.js"}, Host: "railway"},
		{SystemKey: "site", Name: "Site Composition"},
		{SystemKey: "pages", Name: "Pages", ParentKey: "site", Files: []string{"src/App.tsx", "src/main.tsx"}},
		{SystemKey: "design", Name: "Visual Design", Files: []string{"src/styles.css"}},
	}
	if _, err := AddArchitectureProposalDraftChunk(database, draft.ID, "ws", "site", systems); err != nil {
		t.Fatal(err)
	}
	status, err := GetArchitectureProposalDraft(database, draft.ID, "ws")
	if err != nil {
		t.Fatal(err)
	}
	var named []string
	for _, system := range status.Unhosted {
		if system.HostID != "railway" || system.Host != "Railway" {
			t.Fatalf("unhosted %s offered host %s (%s)", system.Name, system.Host, system.HostID)
		}
		named = append(named, system.Name)
	}
	if strings.Join(named, ",") != "Site Composition,Visual Design" {
		t.Fatalf("unhosted = %v, want the two top-level systems without a host", named)
	}

	// A resend that changes anything but hosts is still refused.
	changed := append([]DraftSystem(nil), systems...)
	changed[3] = DraftSystem{SystemKey: "design", Name: "Styles", Files: []string{"src/styles.css"}}
	if _, err := AddArchitectureProposalDraftChunk(database, draft.ID, "ws", "site", changed); err == nil || !strings.Contains(err.Error(), "only host") {
		t.Fatalf("a resend renaming a system was accepted: %v", err)
	}
	hosted := append([]DraftSystem(nil), systems...)
	hosted[1].Host, hosted[3].Host = "railway", "Railway"
	if _, err := AddArchitectureProposalDraftChunk(database, draft.ID, "ws", "site", hosted); err != nil {
		t.Fatal(err)
	}
	// The root covers tests too: they are named, and the agent, which knows
	// they never ship, leaves them off.
	if _, err := AddArchitectureProposalDraftChunk(database, draft.ID, "ws", "build", []DraftSystem{
		{SystemKey: "build", Name: "Build Configuration", Files: []string{"vite.config.ts"}, Host: "railway"},
		{SystemKey: "tests", Name: "Tests", Files: []string{"tests/app.test.ts"}},
	}); err != nil {
		t.Fatal(err)
	}
	status, err = GetArchitectureProposalDraft(database, draft.ID, "ws")
	if err != nil {
		t.Fatal(err)
	}
	if len(status.Unhosted) != 1 || status.Unhosted[0].Name != "Tests" {
		t.Fatalf("unhosted after hosting = %+v, want only Tests", status.Unhosted)
	}
	proposal, err := CommitArchitectureProposalDraft(database, draft.ID, "ws")
	if err != nil {
		t.Fatal(err)
	}
	for _, system := range proposal.Round.Systems {
		want := system.ParentRefType == "scope" && system.SystemKey != "tests"
		if (system.HostRefID == "railway") != want {
			t.Fatalf("%s host = %q", system.Name, system.HostRefID)
		}
	}
	committed, err := GetArchitectureProposalDraft(database, draft.ID, "ws")
	if err != nil {
		t.Fatal(err)
	}
	if committed.Unhosted != nil {
		t.Fatalf("a committed draft still lists unhosted systems: %+v", committed.Unhosted)
	}
}
