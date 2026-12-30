package db

import (
	"bytes"
	"database/sql"
	"encoding/json"
	"fmt"
	"path"
	"strings"
	"time"

	"github.com/google/uuid"
)

// DraftSystem is deliberately small: an agent only needs to name a boundary,
// link it to a parent key, and list repository-relative files.
type DraftSystem struct {
	SystemKey   string   `json:"systemKey"`
	Name        string   `json:"name"`
	Description string   `json:"description"`
	ParentKey   string   `json:"parentKey"`
	RootID      string   `json:"rootId"`
	Files       []string `json:"files"`
	// Host names the hosting infra node (Railway, Docker, ...) a top-level
	// system runs on, by id or name.
	Host string `json:"host,omitempty"`
	// Color is a top-level system's #rrggbb. A root left without one gets
	// the least used curated color when the draft is committed.
	Color string `json:"color,omitempty"`
}

// DraftSystems is a chunk's systems as an agent sent them. They decode
// strictly: an unknown key (filePaths for files, say) would otherwise be
// dropped in silence, leave the system owning nothing, and surface only at
// commit as "no proposed system owns a file" - after the chunk is stored and
// can no longer be corrected under its chunkId.
type DraftSystems []DraftSystem

func (systems *DraftSystems) UnmarshalJSON(raw []byte) error {
	decoder := json.NewDecoder(bytes.NewReader(raw))
	decoder.DisallowUnknownFields()
	var decoded []DraftSystem
	if err := decoder.Decode(&decoded); err != nil {
		return fmt.Errorf("systems: %s; each system takes systemKey, name, description, parentKey, rootId, files and host", strings.TrimPrefix(err.Error(), "json: "))
	}
	*systems = decoded
	return nil
}

type ArchitectureProposalDraft struct {
	ID          string        `json:"sessionId"`
	WorkspaceID string        `json:"workspaceId"`
	Rationale   string        `json:"rationale"`
	Status      string        `json:"status"`
	ProposalID  string        `json:"proposalId,omitempty"`
	ChunkCount  int           `json:"chunkCount"`
	ChunkIDs    []string      `json:"chunkIds"`
	Systems     []DraftSystem `json:"systems"`
	UpdatedAt   int64         `json:"updatedAt"`
	// Skipped is set only on the reply to an added chunk: the files of that
	// chunk that were left out, and why.
	Skipped []SkippedDraftFile `json:"skipped,omitempty"`
	// Unhosted is set on a status read of an open draft: the top-level
	// systems a host deploys by folder that name no host.
	Unhosted []UnhostedDraftSystem `json:"unhosted,omitempty"`
}

// DraftFileNotIndexed is the reason for a path with no row in files. The API
// layer says more, since it knows which file types the indexer admits.
const DraftFileNotIndexed = "not indexed"

type SkippedDraftFile struct {
	SystemKey string `json:"systemKey"`
	Path      string `json:"path"`
	Reason    string `json:"reason"`
}

type MappingCoverage struct {
	IndexedSourceFiles int                  `json:"indexedSourceFiles"`
	PlacedSourceFiles  int                  `json:"placedSourceFiles"`
	MissingSourceFiles int                  `json:"missingSourceFiles"`
	Missing            []MappingMissingFile `json:"missing,omitempty"`
	NextOffset         *int                 `json:"nextOffset,omitempty"`
}

type MappingMissingFile struct {
	RootID string `json:"rootId"`
	Path   string `json:"path"`
}

// Compare the saved draft with the current source index. A rootless path
// counts only while it resolves unambiguously within the workspace.
func mappingDraftCoverage(reader Reader, draft *ArchitectureProposalDraft, offset int) (*MappingCoverage, error) {
	const pageSize = 50
	type fileKey struct{ root, path string }
	placed := make(map[fileKey]bool)
	for _, system := range draft.Systems {
		for _, file := range system.Files {
			placed[fileKey{system.RootID, file}] = true
		}
	}
	rows, err := reader.Query(`
		WITH indexed AS (
			SELECT f.root_id, f.rel_path, f.language, COUNT(*) OVER (PARTITION BY f.rel_path) AS matches
			FROM files f JOIN roots r ON r.id=f.root_id WHERE r.workspace_id=?
		)
		SELECT root_id, rel_path, matches FROM indexed
		WHERE language NOT IN ('markdown','text') ORDER BY root_id, rel_path`, draft.WorkspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	coverage := &MappingCoverage{}
	for rows.Next() {
		var file MappingMissingFile
		var matches int
		if err := rows.Scan(&file.RootID, &file.Path, &matches); err != nil {
			return nil, err
		}
		coverage.IndexedSourceFiles++
		if placed[fileKey{file.RootID, file.Path}] || (matches == 1 && placed[fileKey{"", file.Path}]) {
			coverage.PlacedSourceFiles++
			continue
		}
		if coverage.MissingSourceFiles >= offset && len(coverage.Missing) < pageSize {
			coverage.Missing = append(coverage.Missing, file)
		}
		coverage.MissingSourceFiles++
	}
	if offset < coverage.MissingSourceFiles-len(coverage.Missing) {
		next := offset + len(coverage.Missing)
		coverage.NextOffset = &next
	}
	return coverage, rows.Err()
}

func GetMappingDraftStatus(database *sql.DB, id, workspaceID string, offset int) (*ArchitectureProposalDraft, *MappingCoverage, error) {
	tx, err := database.Begin()
	if err != nil {
		return nil, nil, err
	}
	defer tx.Rollback()
	draft, err := getArchitectureProposalDraft(tx, id, workspaceID)
	if err != nil {
		return nil, nil, err
	}
	if err := withUnhostedSystems(tx, draft); err != nil {
		return nil, nil, err
	}
	coverage, err := mappingDraftCoverage(tx, draft, offset)
	return draft, coverage, err
}

// withUnhostedSystems fills a status read of an open draft with the systems
// it left off a host that deploys them.
func withUnhostedSystems(reader proposalReader, draft *ArchitectureProposalDraft) error {
	if draft.Status != "open" {
		return nil
	}
	unhosted, err := draftUnhostedSystems(reader, draft)
	draft.Unhosted = unhosted
	return err
}

func BeginArchitectureProposalDraft(database *sql.DB, workspaceID, rationale string) (*ArchitectureProposalDraft, error) {
	if workspaceID == "" {
		return nil, fmt.Errorf("workspace id is required")
	}
	var exists int
	if err := database.QueryRow(`SELECT EXISTS(SELECT 1 FROM workspaces WHERE id=?)`, workspaceID).Scan(&exists); err != nil {
		return nil, err
	}
	if exists == 0 {
		return nil, fmt.Errorf("workspace %s does not exist", workspaceID)
	}
	id, now := uuid.NewString(), time.Now().UnixMilli()
	_, err := database.Exec(`INSERT INTO architecture_proposal_drafts(id,workspace_id,rationale,created_at,updated_at) VALUES(?,?,?,?,?)`, id, workspaceID, rationale, now, now)
	if err != nil {
		return nil, err
	}
	return &ArchitectureProposalDraft{ID: id, WorkspaceID: workspaceID, Rationale: rationale, Status: "open", Systems: []DraftSystem{}, UpdatedAt: now}, nil
}

type proposalReader interface {
	QueryRow(string, ...any) *sql.Row
	Query(string, ...any) (*sql.Rows, error)
}

func GetArchitectureProposalDraft(database *sql.DB, id, workspaceID string) (*ArchitectureProposalDraft, error) {
	draft, err := getArchitectureProposalDraft(database, id, workspaceID)
	if err != nil {
		return nil, err
	}
	return draft, withUnhostedSystems(database, draft)
}

func getArchitectureProposalDraft(database proposalReader, id, workspaceID string) (*ArchitectureProposalDraft, error) {
	draft := &ArchitectureProposalDraft{ID: id, WorkspaceID: workspaceID, Systems: []DraftSystem{}, ChunkIDs: []string{}}
	err := database.QueryRow(`SELECT rationale,status,proposal_id,updated_at FROM architecture_proposal_drafts WHERE id=? AND workspace_id=?`, id, workspaceID).
		Scan(&draft.Rationale, &draft.Status, &draft.ProposalID, &draft.UpdatedAt)
	if err != nil {
		return nil, err
	}
	rows, err := database.Query(`SELECT chunk_id,systems_json FROM architecture_proposal_draft_chunks WHERE draft_id=? ORDER BY ordinal`, id)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	for rows.Next() {
		var raw, chunkID string
		if err := rows.Scan(&chunkID, &raw); err != nil {
			return nil, err
		}
		var systems []DraftSystem
		if err := json.Unmarshal([]byte(raw), &systems); err != nil {
			return nil, err
		}
		draft.Systems = append(draft.Systems, systems...)
		draft.ChunkIDs = append(draft.ChunkIDs, chunkID)
		draft.ChunkCount++
	}
	return draft, rows.Err()
}

func ListOpenArchitectureProposalDrafts(database *sql.DB, workspaceID string) ([]ArchitectureProposalDraft, error) {
	rows, err := database.Query(`SELECT id FROM architecture_proposal_drafts WHERE workspace_id=? AND status='open' ORDER BY updated_at DESC`, workspaceID)
	if err != nil {
		return nil, err
	}
	ids := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			rows.Close()
			return nil, err
		}
		ids = append(ids, id)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	drafts := make([]ArchitectureProposalDraft, 0, len(ids))
	for _, id := range ids {
		draft, err := GetArchitectureProposalDraft(database, id, workspaceID)
		if err != nil {
			return nil, err
		}
		drafts = append(drafts, *draft)
	}
	return drafts, nil
}

func validateDraftSystem(system DraftSystem) error {
	if strings.TrimSpace(system.SystemKey) == "" || strings.TrimSpace(system.Name) == "" {
		return fmt.Errorf("each system needs a systemKey and name")
	}
	if system.Color != "" {
		if _, ok := NormalizeSystemColor(system.Color); !ok {
			return fmt.Errorf("system %s: color must be #rrggbb", system.SystemKey)
		}
	}
	for _, file := range system.Files {
		clean := path.Clean(strings.ReplaceAll(file, "\\", "/"))
		if file == "" || clean == "." || clean == ".." || strings.HasPrefix(clean, "../") || strings.HasPrefix(clean, "/") || strings.Contains(file, ":") {
			return fmt.Errorf("invalid relative file path %q", file)
		}
	}
	return nil
}

// Each chunk is atomic and idempotent. A changed retry gets a conflict rather
// than silently replacing part of a map the agent may already have built on.
//
// A file that cannot be placed does not fail the chunk: it is left out and
// returned in Skipped with the reason, so one stylesheet in a batch of forty
// source files costs the agent a note, not a rebuilt batch.
func AddArchitectureProposalDraftChunk(database *sql.DB, id, workspaceID, chunkID string, systems []DraftSystem) (*ArchitectureProposalDraft, error) {
	if strings.TrimSpace(chunkID) == "" {
		return nil, fmt.Errorf("chunkId is required")
	}
	if len(systems) == 0 {
		return nil, fmt.Errorf("systems are required")
	}
	for _, system := range systems {
		if err := validateDraftSystem(system); err != nil {
			return nil, err
		}
	}
	tx, err := database.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback() //nolint:errcheck
	var status string
	if err := tx.QueryRow(`SELECT status FROM architecture_proposal_drafts WHERE id=? AND workspace_id=?`, id, workspaceID).Scan(&status); err != nil {
		return nil, err
	}
	rows, err := tx.Query(`SELECT chunk_id,systems_json FROM architecture_proposal_draft_chunks WHERE draft_id=?`, id)
	if err != nil {
		return nil, err
	}
	// What the other chunks already hold. This chunk's own earlier copy is set
	// aside so a retry is compared with it, not rejected as its own duplicate.
	keys, fileOwner := map[string]bool{}, map[string]string{}
	previous, retried := "", false
	for rows.Next() {
		var savedID, saved string
		if err := rows.Scan(&savedID, &saved); err != nil {
			rows.Close()
			return nil, err
		}
		if savedID == chunkID {
			previous, retried = saved, true
			continue
		}
		var previousSystems []DraftSystem
		if err := json.Unmarshal([]byte(saved), &previousSystems); err != nil {
			rows.Close()
			return nil, err
		}
		for _, system := range previousSystems {
			keys[system.SystemKey] = true
			for _, file := range system.Files {
				fileOwner[system.RootID+":"+file] = system.Name
			}
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	rows.Close()
	// Keep the files that are indexed and not yet placed; note the rest.
	placed := make([]DraftSystem, len(systems))
	skipped := []SkippedDraftFile{}
	for index, system := range systems {
		placed[index] = system
		if system.Files == nil {
			continue
		}
		kept := make([]string, 0, len(system.Files))
		for _, file := range system.Files {
			var matches int
			var language sql.NullString
			if err := tx.QueryRow(`SELECT COUNT(*),MIN(f.language) FROM files f JOIN roots r ON r.id=f.root_id WHERE r.workspace_id=? AND f.rel_path=? AND (?='' OR r.id=?)`, workspaceID, file, system.RootID, system.RootID).Scan(&matches, &language); err != nil {
				return nil, err
			}
			fileKey := system.RootID + ":" + file
			reason := ""
			switch owner, taken := fileOwner[fileKey]; {
			case matches == 0:
				reason = DraftFileNotIndexed
			case matches > 1:
				reason = "ambiguous across roots; set rootId on the system and assign it again"
			case language.String == "markdown" || language.String == "text":
				reason = "documentation belongs in Documents, not in a system"
			case taken:
				reason = fmt.Sprintf("already placed in %q in this session", owner)
			}
			if reason != "" {
				skipped = append(skipped, SkippedDraftFile{SystemKey: system.SystemKey, Path: file, Reason: reason})
				continue
			}
			fileOwner[fileKey] = system.Name
			kept = append(kept, file)
		}
		placed[index].Files = kept
	}
	raw, err := json.Marshal(placed)
	if err != nil {
		return nil, err
	}
	finish := func() (*ArchitectureProposalDraft, error) {
		if err := tx.Commit(); err != nil {
			return nil, err
		}
		draft, err := GetArchitectureProposalDraft(database, id, workspaceID)
		if err != nil {
			return nil, err
		}
		draft.Skipped = skipped
		return draft, nil
	}
	if retried {
		if previous != string(raw) {
			// A resend may change hosts only: session_status names systems a
			// host deploys that the agent left off, and this is how it adds them.
			if !sameDraftSystemsButHosts(previous, placed) {
				return nil, fmt.Errorf("chunkId already exists with different systems; a resend may change only host")
			}
			if status != "open" {
				return nil, fmt.Errorf("draft is already %s", status)
			}
			if _, err := tx.Exec(`UPDATE architecture_proposal_draft_chunks SET systems_json=? WHERE draft_id=? AND chunk_id=?`, string(raw), id, chunkID); err != nil {
				return nil, err
			}
		}
		return finish()
	}
	if status != "open" {
		return nil, fmt.Errorf("draft is already %s", status)
	}
	for _, system := range placed {
		if keys[system.SystemKey] {
			return nil, fmt.Errorf("duplicate systemKey %q", system.SystemKey)
		}
		keys[system.SystemKey] = true
	}
	var ordinal int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM architecture_proposal_draft_chunks WHERE draft_id=?`, id).Scan(&ordinal); err != nil {
		return nil, err
	}
	now := time.Now().UnixMilli()
	if _, err := tx.Exec(`INSERT INTO architecture_proposal_draft_chunks(draft_id,chunk_id,ordinal,systems_json,created_at) VALUES(?,?,?,?,?)`, id, chunkID, ordinal, string(raw), now); err != nil {
		return nil, err
	}
	if _, err := tx.Exec(`UPDATE architecture_proposal_drafts SET updated_at=? WHERE id=?`, now, id); err != nil {
		return nil, err
	}
	return finish()
}

func CommitArchitectureProposalDraft(database *sql.DB, id, workspaceID string) (*ArchitectureProposal, error) {
	tx, err := database.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	draft, err := getArchitectureProposalDraft(tx, id, workspaceID)
	if err != nil {
		return nil, err
	}
	if draft.Status == "aborted" {
		return nil, fmt.Errorf("draft is already aborted")
	}
	if draft.Status == "committed" {
		tx.Rollback()
		return GetArchitectureProposal(database, draft.ProposalID, workspaceID, false)
	}
	// Versions before v10 saved the proposal and closed its draft in separate
	// transactions. Recover that old crash window without creating a second map.
	var existing string
	err = tx.QueryRow(`SELECT id FROM architecture_proposals WHERE id=? AND workspace_id=?`, id, workspaceID).Scan(&existing)
	if err != nil && err != sql.ErrNoRows {
		return nil, err
	}
	if existing != "" {
		if _, err := tx.Exec(`UPDATE architecture_proposal_drafts SET status='committed',proposal_id=?,updated_at=? WHERE id=? AND workspace_id=?`, existing, time.Now().UnixMilli(), id, workspaceID); err != nil {
			return nil, err
		}
		if err := sealMappingAttemptTx(tx, workspaceID, id, existing); err != nil {
			return nil, err
		}
		if err := tx.Commit(); err != nil {
			return nil, err
		}
		return GetArchitectureProposal(database, existing, workspaceID, false)
	}
	if len(draft.Systems) == 0 {
		return nil, fmt.Errorf("draft needs at least one system")
	}
	byKey := make(map[string]DraftSystem, len(draft.Systems))
	for _, system := range draft.Systems {
		byKey[system.SystemKey] = system
	}
	depths := map[string]int{}
	visiting := map[string]bool{}
	var depthOf func(string) (int, error)
	depthOf = func(key string) (int, error) {
		if depth, ok := depths[key]; ok {
			return depth, nil
		}
		if visiting[key] {
			return 0, fmt.Errorf("hierarchy cycle at %s", key)
		}
		visiting[key] = true
		system := byKey[key]
		depth := 0
		if system.ParentKey != "" {
			if _, ok := byKey[system.ParentKey]; !ok {
				return 0, fmt.Errorf("proposed parent %s does not exist", system.ParentKey)
			}
			parentDepth, err := depthOf(system.ParentKey)
			if err != nil {
				return 0, err
			}
			depth = parentDepth + 1
		}
		visiting[key] = false
		depths[key] = depth
		return depth, nil
	}
	round := ArchitectureProposalRound{Rationale: draft.Rationale, Coverage: "no_change", Systems: []ArchitectureProposalSystem{}, Memberships: []ArchitectureProposalMembership{}}
	live, err := GetSystems(database, workspaceID)
	if err != nil {
		return nil, err
	}
	rootColors := draftRootColors(draft.Systems, countSystemColors(live))
	for _, system := range draft.Systems {
		depth, err := depthOf(system.SystemKey)
		if err != nil {
			return nil, err
		}
		parentType := "scope"
		if system.ParentKey != "" {
			parentType = "proposed_system"
		}
		color, _ := NormalizeSystemColor(system.Color)
		if system.ParentKey == "" {
			color = rootColors[system.SystemKey]
		}
		round.Systems = append(round.Systems, ArchitectureProposalSystem{SystemKey: system.SystemKey, Name: system.Name, Description: system.Description, ParentRefType: parentType, ParentRefID: system.ParentKey, HostRefID: system.Host, Color: color, Depth: depth})
		for _, file := range system.Files {
			round.Memberships = append(round.Memberships, ArchitectureProposalMembership{RootID: system.RootID, FilePath: file, TargetSystemKey: system.SystemKey, Disposition: "assign"})
		}
	}
	if len(round.Memberships) > 0 {
		round.Coverage = "complete"
	}
	// A system made only of files Ambio does not index had them skipped as
	// each chunk was saved; it is left out rather than shown empty in review.
	if err := dropEmptySystems(&round); err != nil {
		return nil, err
	}
	// The immediate write transaction freezes the exact chunk set while the
	// proposal and its mapping receipt are created. Abort/add cannot interleave.
	var notes string
	err = tx.QueryRow(`SELECT notes FROM mapping_attempts WHERE workspace_id=? AND id=?`, workspaceID, id).Scan(&notes)
	if err != nil && err != sql.ErrNoRows {
		return nil, err
	}
	if err == nil {
		if err := mappingActiveTx(tx, workspaceID, id); err != nil {
			return nil, err
		}
		var entries []string
		if err := json.Unmarshal([]byte(notes), &entries); err != nil {
			return nil, err
		}
		round.EvidenceSummary = strings.Join(entries, "\n\n")
		coverage, err := mappingDraftCoverage(tx, draft, 0)
		if err != nil {
			return nil, err
		}
		if coverage.MissingSourceFiles > 0 {
			round.Coverage = "partial"
		}
	}
	proposal, err := createArchitectureProposalTx(tx, ArchitectureProposal{ID: id, WorkspaceID: workspaceID, ParentScopeType: "workspace", CreatedBy: "agent", Round: round})
	if err != nil {
		return nil, err
	}
	if _, err := tx.Exec(`UPDATE architecture_proposal_drafts SET status='committed',proposal_id=?,updated_at=? WHERE id=? AND workspace_id=? AND status='open'`, proposal.ID, time.Now().UnixMilli(), id, workspaceID); err != nil {
		return nil, err
	}
	if err := sealMappingAttemptTx(tx, workspaceID, id, proposal.ID); err != nil {
		return nil, err
	}
	if err := applyDraftHostLabelsTx(tx, id, workspaceID); err != nil {
		return nil, err
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}

	return proposal, nil
}

func AbortArchitectureProposalDraft(database *sql.DB, id, workspaceID string) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	var mapping int
	if err := tx.QueryRow(`SELECT COUNT(*) FROM mapping_attempts WHERE id=? AND workspace_id=?`, id, workspaceID).Scan(&mapping); err != nil {
		return err
	}
	if mapping != 0 {
		return fmt.Errorf("mapping drafts must be stopped through their mapping attempt")
	}
	result, err := tx.Exec(`UPDATE architecture_proposal_drafts SET status='aborted',updated_at=? WHERE id=? AND workspace_id=? AND status='open'`, time.Now().UnixMilli(), id, workspaceID)
	if err != nil {
		return err
	}
	changed, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if changed == 0 {
		return fmt.Errorf("draft is missing or already closed")
	}
	if _, err := tx.Exec(`DELETE FROM architecture_proposal_draft_chunks WHERE draft_id=?`, id); err != nil {
		return err
	}
	return tx.Commit()
}

// sameDraftSystemsButHosts reports whether a saved chunk and its resend hold
// the same systems and files, differing at most in host.
func sameDraftSystemsButHosts(saved string, resent []DraftSystem) bool {
	var previous []DraftSystem
	if json.Unmarshal([]byte(saved), &previous) != nil || len(previous) != len(resent) {
		return false
	}
	for index := range previous {
		a, b := previous[index], resent[index]
		a.Host, b.Host = "", ""
		left, _ := json.Marshal(a)
		right, _ := json.Marshal(b)
		if string(left) != string(right) {
			return false
		}
	}
	return true
}
