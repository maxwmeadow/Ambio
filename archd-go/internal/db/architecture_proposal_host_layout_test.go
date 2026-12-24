package db

import (
	"database/sql"
	"testing"
)

type floorRow struct {
	parent, parentType, containment string
	x, y, width, height             float64
	placedBy                        string
}

func floorRows(t *testing.T, database *sql.DB) map[string]floorRow {
	t.Helper()
	rows, err := database.Query(`SELECT node_id,COALESCE(parent_node_id,''),COALESCE(parent_node_type,''),containment_kind,position_x,position_y,width*scale,height*scale,placed_by FROM floor_layouts WHERE workspace_id='ws' AND node_type!='file'`)
	if err != nil {
		t.Fatal(err)
	}
	defer rows.Close()
	out := map[string]floorRow{}
	for rows.Next() {
		var id string
		var row floorRow
		if err := rows.Scan(&id, &row.parent, &row.parentType, &row.containment, &row.x, &row.y, &row.width, &row.height, &row.placedBy); err != nil {
			t.Fatal(err)
		}
		out[id] = row
	}
	return out
}

// hostReview is a mapping like Tapewarden's: a test suite the agent left off
// every host, and two systems that run on Netlify. The systems' saved
// positions are inside the host frame, as the review canvas stores them.
func hostReview(t *testing.T) (*sql.DB, *ArchitectureProposal) {
	t.Helper()
	database, err := Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = database.Close() })
	steps := []error{
		UpsertWorkspace(database, Workspace{ID: "ws", Name: "hosted review"}),
		UpsertRoot(database, Root{ID: "root", WorkspaceID: "ws", Path: t.TempDir(), IsPrimary: true}),
		UpsertInfraNode(database, &InfraNode{ID: "netlify", WorkspaceID: "ws", Name: "Netlify", Category: "platform", Service: "netlify/platform", Status: "proposed"}),
	}
	for _, file := range []string{"tests/a.ts", "src/api.ts", "src/web.ts"} {
		steps = append(steps, UpsertFile(database, File{ID: file, RootID: "root", Path: file, RelPath: file, Language: "typescript"}))
	}
	for _, err := range steps {
		if err != nil {
			t.Fatal(err)
		}
	}
	draft, err := BeginArchitectureProposalDraft(database, "ws", "Map with a host")
	if err != nil {
		t.Fatal(err)
	}
	if _, err := AddArchitectureProposalDraftChunk(database, draft.ID, "ws", "all", []DraftSystem{
		{SystemKey: "tests", Name: "Tests", Files: []string{"tests/a.ts"}},
		{SystemKey: "api", Name: "API", Files: []string{"src/api.ts"}, Host: "netlify"},
		{SystemKey: "web", Name: "Web", Files: []string{"src/web.ts"}, Host: "netlify"},
	}); err != nil {
		t.Fatal(err)
	}
	proposal, err := CommitArchitectureProposalDraft(database, draft.ID, "ws")
	if err != nil {
		t.Fatal(err)
	}
	layout := func(key string, x, y, width, height float64) ArchitectureProposalLayout {
		return ArchitectureProposalLayout{NodeType: "system", NodeKey: key, ParentRefType: "scope", PositionX: x, PositionY: y, Width: width, Height: height, Scale: 1, InteriorScale: 1}
	}
	proposal, err = ApplyArchitectureProposalLayouts(database, proposal.ID, "ws", proposal.CurrentRevision, []ArchitectureProposalLayout{
		layout("tests", 60, -457, 1708, 841), layout("api", 12, 35, 800, 600), layout("web", 824, 35, 500, 600),
	})
	if err != nil {
		t.Fatal(err)
	}
	return database, proposal
}

func approve(t *testing.T, database *sql.DB, proposal *ArchitectureProposal, key string) string {
	t.Helper()
	system, err := DecideArchitectureProposalSystem(database, proposal.ID, "ws", key, proposal.CurrentRevision, ArchitectureProposalDecision{Decision: ProposalDecisionApproved})
	if err != nil {
		t.Fatal(err)
	}
	return *system.MaterializedSystemID
}

func assertHosted(t *testing.T, database *sql.DB, tests, api, web string) {
	t.Helper()
	rows := floorRows(t, database)
	host, ok := rows["netlify"]
	if !ok {
		t.Fatal("the host frame was never saved, so the live Floor is free to fill it by folder")
	}
	if rows[tests].parent != "" || rows[tests].x != 60 || rows[tests].y != -457 {
		t.Fatalf("the unhosted system moved: %+v", rows[tests])
	}
	for id, x := range map[string]float64{api: 12, web: 824} {
		if row := rows[id]; row.parent != "netlify" || row.parentType != "infra" || row.containment != "hosted_by" || row.x != x || row.y != 35 {
			t.Fatalf("hosted system saved outside its host: %+v", row)
		}
		if row := rows[id]; row.x+row.width > host.width || row.y+row.height > host.height {
			t.Fatalf("host %+v does not hold %+v", host, row)
		}
	}
	other := rows[tests]
	if host.x < other.x+other.width && host.x+host.width > other.x && host.y < other.y+other.height && host.y+host.height > other.y {
		t.Fatalf("host %+v covers the unhosted system %+v", host, other)
	}
}

// Approving one system at a time saves the same map as finishing in one go,
// in any order.
func TestReviewedHostsHoldTheirSystemsWhateverTheApprovalOrder(t *testing.T) {
	for name, order := range map[string][]string{
		"unhosted first": {"tests", "api", "web"},
		"hosted first":   {"api", "web", "tests"},
		"finish only":    {},
		"partly decided": {"tests", "api"},
	} {
		t.Run(name, func(t *testing.T) {
			database, proposal := hostReview(t)
			for _, key := range order {
				id := approve(t, database, proposal, key)
				// The Floor behind the review sees every step, so each one must
				// already be complete.
				if key != "tests" {
					rows := floorRows(t, database)
					if _, saved := rows["netlify"]; !saved || rows[id].parent != "netlify" {
						t.Fatalf("after approving %s: host saved=%v, system=%+v", key, saved, rows[id])
					}
				}
			}
			finalized, err := FinalizeArchitectureProposal(database, proposal.ID, "ws", proposal.CurrentRevision, "max")
			if err != nil {
				t.Fatal(err)
			}
			ids := map[string]string{}
			for _, system := range finalized.Round.Systems {
				ids[system.SystemKey] = *system.MaterializedSystemID
			}
			assertHosted(t, database, ids["tests"], ids["api"], ids["web"])
		})
	}
}

// The live map opens with the host frame the reviewer saw. A frame that would
// cover something else is moved clear instead.
func TestApprovalSavesTheReviewedHostFrame(t *testing.T) {
	for name, tc := range map[string]struct{ y, want float64 }{
		"as drawn":      {y: 500, want: 500},
		"would overlap": {y: 0, want: 841 - 457 + hostFrameRootGap},
	} {
		t.Run(name, func(t *testing.T) {
			database, proposal := hostReview(t)
			frame := ProposalHostFrame{HostID: "netlify", PositionX: 60, PositionY: tc.y, Width: 1500, Height: 700, Scale: 1, InteriorScale: 1}
			tests := approve(t, database, proposal, "tests")
			var ids []string
			for _, key := range []string{"api", "web"} {
				system, err := DecideArchitectureProposalSystem(database, proposal.ID, "ws", key, proposal.CurrentRevision, ArchitectureProposalDecision{Decision: ProposalDecisionApproved, HostFrames: []ProposalHostFrame{frame}})
				if err != nil {
					t.Fatal(err)
				}
				ids = append(ids, *system.MaterializedSystemID)
			}
			assertHosted(t, database, tests, ids[0], ids[1])
			if host := floorRows(t, database)["netlify"]; host.x != 60 || host.y != tc.want || host.width != 1500 || host.height != 700 || host.placedBy != PlacedByAuto {
				t.Fatalf("host = %+v", host)
			}
		})
	}
}

// A container the mapping used is saved inside the platform that runs it.
func TestApprovalSavesTheWholeHostChain(t *testing.T) {
	database, proposal := hostReview(t)
	if err := UpsertInfraNode(database, &InfraNode{ID: "cloud", WorkspaceID: "ws", Name: "Cloud", Category: "platform", Service: "cloud/cloud", Status: "proposed"}); err != nil {
		t.Fatal(err)
	}
	if err := UpsertInfraContent(database, &InfraContent{WorkspaceID: "ws", InfraID: "cloud", Kind: "hosts", Name: "site", Detail: []byte(`{"dir":".","via":"netlify/platform"}`), Source: "parser"}); err != nil {
		t.Fatal(err)
	}
	tests, api, web := approve(t, database, proposal, "tests"), approve(t, database, proposal, "api"), approve(t, database, proposal, "web")
	rows := floorRows(t, database)
	inner, outer, other := rows["netlify"], rows["cloud"], rows[tests]
	if inner.parent != "cloud" || inner.containment != "hosted_by" || outer.parent != "" || outer.width == 0 {
		t.Fatalf("inner = %+v, outer = %+v", inner, outer)
	}
	if inner.x+inner.width > outer.width || inner.y+inner.height > outer.height {
		t.Fatalf("outer %+v does not hold inner %+v", outer, inner)
	}
	if rows[api].parent != "netlify" || rows[web].parent != "netlify" {
		t.Fatalf("api = %+v, web = %+v", rows[api], rows[web])
	}
	if outer.y < other.y+other.height && outer.y+outer.height > other.y {
		t.Fatalf("outer %+v covers %+v", outer, other)
	}
}

// Mapping more systems onto a host someone arranged keeps their arrangement.
func TestApprovalKeepsAnArrangedHost(t *testing.T) {
	database, proposal := hostReview(t)
	if _, err := database.Exec(`INSERT INTO systems(id,workspace_id,name,source,created_at,updated_at) VALUES('old','ws','Old','user',1,1)`); err != nil {
		t.Fatal(err)
	}
	if _, err := database.Exec(`UPDATE infra_nodes SET status='confirmed' WHERE id='netlify'`); err != nil {
		t.Fatal(err)
	}
	infra, host := "infra", "netlify"
	if _, err := ApplyFloorLayoutBatch(database, "ws", []FloorLayout{
		{NodeID: "netlify", NodeType: "infra", PositionX: 5000, PositionY: 40, Width: 900, Height: 500, Scale: 1, InteriorScale: 1, PlacedBy: PlacedByHand},
		{NodeID: "old", NodeType: "system", ParentNodeID: &host, ParentNodeType: &infra, PositionX: 12, PositionY: 48, Width: 600, Height: 400, Scale: 1, InteriorScale: 1, PlacedBy: PlacedByHand},
	}); err != nil {
		t.Fatal(err)
	}
	frame := ProposalHostFrame{HostID: "netlify", PositionX: 60, PositionY: 500, Width: 1500, Height: 700, Scale: 1, InteriorScale: 1}
	if _, err := FinalizeArchitectureProposal(database, proposal.ID, "ws", proposal.CurrentRevision, "max", frame); err != nil {
		t.Fatal(err)
	}
	rows := floorRows(t, database)
	saved := rows["netlify"]
	if saved.x != 5000 || saved.y != 40 || rows["old"].x != 12 || rows["old"].y != 48 {
		t.Fatalf("the arranged host moved: host = %+v, old = %+v", saved, rows["old"])
	}
	inside := map[string]hostRect{}
	for id, row := range rows {
		if row.parent == "netlify" {
			inside[id] = hostRect{row.x, row.y, row.width, row.height}
			if row.x+row.width > saved.width || row.y+row.height > saved.height {
				t.Fatalf("host %+v does not hold %+v", saved, row)
			}
		}
	}
	if len(inside) != 3 {
		t.Fatalf("host holds %d systems, want 3", len(inside))
	}
	for a, left := range inside {
		for b, right := range inside {
			if a != b && left.overlaps(right) {
				t.Fatalf("%+v overlaps %+v", left, right)
			}
		}
	}
}
