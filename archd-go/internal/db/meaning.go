package db

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"sort"
	"strings"
	"time"

	"github.com/google/uuid"
)

// Meaning edits change what the architecture says without touching code:
// naming, grouping and nesting systems, and which system a file belongs to.
// Systems are Ambio's interpretation of the code, so a human or an agent may
// change them freely - but every change is atomic, attributed and journaled,
// which is what makes it reviewable and undoable (docs/PRODUCT.md §2).
//
// Position and size are presentation and never come through here; neither
// does anything that needs the code itself to change.

// Meaning edit operations.
const (
	MeaningCreate   = "create"   // a new system, optionally holding files
	MeaningRename   = "rename"   // a system's name
	MeaningDescribe = "describe" // a system's description (not journaled)
	MeaningNest     = "nest"     // a system under another, or at the top level
	MeaningAssign   = "assign"   // files into a system, or out of every system
	MeaningMerge    = "merge"    // one system's contents into another; it goes
	MeaningUngroup  = "ungroup"  // a system's contents up a level; it goes
)

// MeaningActor says who made an edit. It is always stated by the caller and
// never inferred: the renderer speaks for the human, the MCP server for a
// named agent.
type MeaningActor struct {
	Kind      string `json:"kind"` // "human" | "agent"
	Agent     string `json:"agent,omitempty"`
	SessionID string `json:"sessionId,omitempty"`
}

// MeaningEdit is one requested change. Which fields matter depends on Op:
//
//	create   SystemID (optional, generated when empty), Name, ParentID, Description, FileIDs
//	rename   SystemID, Name
//	describe SystemID, Description
//	nest     SystemID, ParentID (nil or "" = top level)
//	assign   FileIDs, SystemID ("" = out of every system)
//	merge    SystemID (the one that goes), IntoSystemID
//	ungroup  SystemID
type MeaningEdit struct {
	Op           string   `json:"op"`
	SystemID     string   `json:"systemId,omitempty"`
	Name         string   `json:"name,omitempty"`
	Description  *string  `json:"description,omitempty"`
	ParentID     *string  `json:"parentId,omitempty"`
	FileIDs      []string `json:"fileIds,omitempty"`
	IntoSystemID string   `json:"intoSystemId,omitempty"`
	// Color is a new system's own color. Without one, a system nothing colors
	// gets the next swatch (system_colors.go). Never read from the edits
	// endpoint, which carries meaning only.
	Color *string `json:"-"`
	// agentNotes is initial metadata for a portable map's new systems.
	agentNotes *string
	// fromBranch marks an edit written by a merge of branch maps.
	fromBranch bool
}

// MeaningChange reports what one edit did. Changed is false for an edit that
// asked for what was already true; such edits write nothing.
type MeaningChange struct {
	Op       string  `json:"op"`
	SystemID string  `json:"systemId,omitempty"`
	Changed  bool    `json:"changed"`
	EventIDs []int64 `json:"eventIds,omitempty"`
}

// FileAssignmentChange is one file's new owner, for live broadcast.
type FileAssignmentChange struct {
	FileID   string  `json:"fileId"`
	SystemID *string `json:"systemId"`
}

// MeaningResult is everything a batch changed, in the order it happened.
type MeaningResult struct {
	Changes          []MeaningChange        `json:"changes"`
	UpsertedSystems  []System               `json:"upsertedSystems"`
	DeletedSystemIDs []string               `json:"deletedSystemIds"`
	Assignments      []FileAssignmentChange `json:"assignments"`
	// CodeFit lists where the code now disagrees with the map (code_fit.go).
	// Filled in by the caller after the batch commits.
	CodeFit []CodeFitFinding `json:"codeFit,omitempty"`
	// Layouts are the Floor rows the batch moved or restored: gaps closed
	// behind members that left a frame, or rows an undo put back.
	Layouts []FloorLayout `json:"layouts,omitempty"`
}

// ErrMeaningEdit marks a request that cannot be applied as asked (unknown
// system, a cycle, a missing name). The HTTP layer maps it to 400.
var ErrMeaningEdit = errors.New("meaning edit")

func meaningErr(format string, args ...any) error {
	return fmt.Errorf("%w: %s", ErrMeaningEdit, fmt.Sprintf(format, args...))
}

func (a MeaningActor) validate() error {
	switch a.Kind {
	case "human":
		return nil
	case "agent":
		if strings.TrimSpace(a.Agent) == "" {
			return meaningErr("an agent edit must name the agent")
		}
		return nil
	default:
		return meaningErr("actor.kind must be human or agent")
	}
}

// source records who authored a system.
func (a MeaningActor) source() string {
	if a.Kind == "agent" {
		return "agent"
	}
	return "user"
}

// meaningBatch holds one batch's view of the workspace while it applies.
type meaningBatch struct {
	tx          *sql.Tx
	workspaceID string
	actor       MeaningActor
	base        StructuralEvent
	systems     map[string]*System
	result      *MeaningResult
	upserted    map[string]bool
	// undoing is the journal row an inverse edit reverses, recorded on the
	// new row so a review can pair the two.
	undoing   int64
	journaled []StructuralEvent
	// layouts collects the Floor rows the batch changed, by key, for the
	// result; layoutOrder keeps their order stable.
	layouts     map[string]FloorLayout
	layoutOrder []string
}

// ApplyMeaningEdits applies a batch of meaning edits in one transaction and
// journals each change. Either every edit applies or none does.
func ApplyMeaningEdits(
	database *sql.DB, workspaceID string, actor MeaningActor, edits []MeaningEdit,
) (MeaningResult, error) {
	return ApplyMeaningEditsOn(database, nil, workspaceID, actor, edits)
}

// MeaningTarget applies a batch to another branch's map instead of the live
// one: on a shadow map's connection (branch_shadow.go), journaled with that
// branch's checkout.
type MeaningTarget struct {
	Shadow *ShadowMap
	RootID string
	Branch string
}

// ApplyMeaningEditsOn is ApplyMeaningEdits on a chosen map; a nil target is
// the live map.
func ApplyMeaningEditsOn(
	database *sql.DB, target *MeaningTarget, workspaceID string, actor MeaningActor, edits []MeaningEdit,
) (MeaningResult, error) {
	// Agents no longer declare their work: an agent's edit belongs to the
	// session Ambio opened for its turn, found from the systems it touches.
	if actor.Kind == "agent" && actor.SessionID == "" {
		entityIDs := []string{}
		for _, edit := range edits {
			for _, id := range []string{edit.SystemID, edit.IntoSystemID} {
				if id != "" {
					entityIDs = append(entityIDs, id)
				}
			}
			if edit.ParentID != nil && *edit.ParentID != "" {
				entityIDs = append(entityIDs, *edit.ParentID)
			}
		}
		actor.SessionID = ActiveWorkSessionIDForEntities(database, workspaceID, entityIDs...)
	}
	return withMeaningBatch(database, target, workspaceID, actor, func(b *meaningBatch) error {
		return b.applyEdits(edits)
	})
}

func (b *meaningBatch) applyEdits(edits []MeaningEdit) error {
	// Each edit's rows after its reflow are the next edit's snapshot.
	var rows map[string]FloorLayout
	for i, edit := range edits {
		// A name or a description never moves anything on the Floor.
		moves := edit.Op != MeaningRename && edit.Op != MeaningDescribe
		if moves && rows == nil {
			var err error
			if rows, err = loadLayoutRows(b.tx, b.workspaceID); err != nil {
				return err
			}
		}
		change, err := b.apply(edit)
		if err != nil {
			return fmt.Errorf("edit %d (%s): %w", i+1, edit.Op, err)
		}
		if moves {
			if rows, err = b.closeGaps(rows, change.EventIDs); err != nil {
				return fmt.Errorf("edit %d (%s): close gaps: %w", i+1, edit.Op, err)
			}
		}
		b.result.Changes = append(b.result.Changes, change)
	}
	return nil
}

func withMeaningBatch(
	database *sql.DB, target *MeaningTarget, workspaceID string, actor MeaningActor, run func(*meaningBatch) error,
) (MeaningResult, error) {
	result := MeaningResult{
		Changes: []MeaningChange{}, UpsertedSystems: []System{},
		DeletedSystemIDs: []string{}, Assignments: []FileAssignmentChange{},
	}
	if err := actor.validate(); err != nil {
		return result, err
	}
	if workspaceID == "" {
		return result, meaningErr("workspaceId is required")
	}

	// History identity: an agent's declared session says which worktree and
	// branch the edit belongs to; otherwise the primary root's.
	base := StructuralEvent{
		WorkspaceID: workspaceID, TS: time.Now().UnixMilli(), Actor: actor.Kind,
	}
	if actor.SessionID != "" {
		if session, err := GetWorkSession(database, workspaceID, actor.SessionID); err == nil {
			base.SessionID = session.ID
			base.RootID, base.Branch = session.RootID, session.Branch
		}
	}
	if target != nil {
		// The branch's own checkout, whatever session the edit came from.
		base.RootID, base.Branch = target.RootID, target.Branch
	}
	base.RootID, base.Branch = completeHistoryIdentity(database, workspaceID, base.RootID, base.Branch)

	var tx *sql.Tx
	var err error
	if target != nil {
		tx, err = target.Shadow.Conn.BeginTx(target.Shadow.ctx, nil)
	} else {
		tx, err = database.Begin()
	}
	if err != nil {
		return result, err
	}
	defer tx.Rollback()

	// Detached revisions share Git's display name. Journal the actual map
	// key so an undo cannot follow that display name to a later checkout.
	if target == nil {
		var live string
		err := tx.QueryRow("SELECT live_branch FROM branch_map_state WHERE workspace_id=?", workspaceID).Scan(&live)
		if err != nil && err != sql.ErrNoRows {
			return result, err
		}
		if strings.HasPrefix(live, DetachedMapPrefix) {
			base.Branch = live
			if root, _, ok := strings.Cut(strings.TrimPrefix(live, DetachedMapPrefix), ":"); ok {
				base.RootID = root
			}
		}
	}
	systems, err := GetSystems(tx, workspaceID)
	if err != nil {
		return result, err
	}
	batch := &meaningBatch{
		tx: tx, workspaceID: workspaceID, actor: actor, base: base,
		systems: make(map[string]*System, len(systems)), result: &result,
		upserted: map[string]bool{},
	}
	for i := range systems {
		batch.systems[systems[i].ID] = &systems[i]
	}
	if err := run(batch); err != nil {
		return MeaningResult{}, err
	}
	if target == nil && len(batch.journaled) > 0 {
		if err := batch.recordNestedBranches(); err != nil {
			return MeaningResult{}, err
		}
	}
	for _, key := range batch.layoutOrder {
		result.Layouts = append(result.Layouts, batch.layouts[key])
	}
	if len(result.Layouts) > 0 {
		if err := bumpFloorLayoutRevisionTx(tx, workspaceID); err != nil {
			return MeaningResult{}, err
		}
	}
	for id := range batch.upserted {
		if system, ok := batch.systems[id]; ok {
			result.UpsertedSystems = append(result.UpsertedSystems, *system)
		}
	}
	if err := tx.Commit(); err != nil {
		return MeaningResult{}, err
	}
	return result, nil
}

func (b *meaningBatch) apply(edit MeaningEdit) (MeaningChange, error) {
	change := MeaningChange{Op: edit.Op, SystemID: edit.SystemID}
	var err error
	switch edit.Op {
	case MeaningCreate:
		change.SystemID, change.EventIDs, err = b.create(edit)
	case MeaningRename:
		change.EventIDs, err = b.rename(edit.SystemID, edit.Name)
	case MeaningDescribe:
		err = b.describe(edit.SystemID, edit.Description)
		change.Changed = err == nil
		return change, err
	case MeaningNest:
		change.EventIDs, err = b.nest(edit.SystemID, optionalID(edit.ParentID))
	case MeaningAssign:
		change.EventIDs, err = b.assign(edit.FileIDs, edit.SystemID)
	case MeaningMerge:
		change.EventIDs, err = b.merge(edit.SystemID, edit.IntoSystemID)
	case MeaningUngroup:
		change.EventIDs, err = b.ungroup(edit.SystemID)
	case meaningColor:
		if !edit.fromBranch {
			return change, meaningErr("unknown op %q", edit.Op)
		}
		change.Changed, err = b.recolor(edit.SystemID, edit.Color)
		return change, err
	default:
		err = meaningErr("unknown op %q", edit.Op)
	}
	change.Changed = len(change.EventIDs) > 0
	return change, err
}

// ─── Operations ───────────────────────────────────────────────────────────────

func (b *meaningBatch) create(edit MeaningEdit) (string, []int64, error) {
	name := strings.TrimSpace(edit.Name)
	if name == "" {
		return "", nil, meaningErr("a new system needs a name")
	}
	id := edit.SystemID
	if id == "" {
		id = uuid.New().String()
	}
	if _, exists := b.systems[id]; exists {
		return "", nil, meaningErr("system %s already exists", id)
	}
	parentID := optionalID(edit.ParentID)
	depth := 0
	if parentID != nil {
		parent, err := b.system(*parentID)
		if err != nil {
			return "", nil, err
		}
		depth = parent.Depth + 1
	}
	now := b.base.TS
	frameID, frameName, err := yieldRepositoryFrameNameTx(b.tx, b.workspaceID, parentID, name, now)
	if err != nil {
		return "", nil, err
	}
	if frameID != "" {
		frame := b.systems[frameID]
		frame.Name, frame.UpdatedAt = frameName, now
		b.upserted[frameID] = true
	}
	system := &System{
		ID: id, WorkspaceID: b.workspaceID, Name: name, ParentID: parentID,
		Source: b.actor.source(), Description: edit.Description, Depth: depth,
		Color: edit.Color, AgentNotes: edit.agentNotes,
		CreatedAt: now, UpdatedAt: now,
	}
	b.giveColor(system)
	if _, err := b.tx.Exec(`
		INSERT INTO systems (id, workspace_id, name, parent_id, source, description,
		                     color, agent_notes, depth, position_x, position_y, created_at, updated_at)
		VALUES (?,?,?,?,?,?,?,?,?,0,0,?,?)`,
		system.ID, system.WorkspaceID, system.Name, system.ParentID, system.Source,
		system.Description, system.Color, system.AgentNotes, system.Depth, now, now); err != nil {
		return "", nil, err
	}
	b.systems[id] = system
	b.upserted[id] = true
	eventID, err := b.journal(StructuralEvent{
		Kind: EventSystemCreated, SubjectID: id, SubjectLabel: name,
	}, map[string]any{"parentId": parentID, "parentName": b.nameOf(parentID)})
	if err != nil {
		return "", nil, err
	}
	events := []int64{eventID}
	if len(edit.FileIDs) > 0 {
		assigned, err := b.assign(edit.FileIDs, id)
		if err != nil {
			return "", nil, err
		}
		events = append(events, assigned...)
	}
	return id, events, nil
}

func (b *meaningBatch) rename(systemID, name string) ([]int64, error) {
	system, err := b.system(systemID)
	if err != nil {
		return nil, err
	}
	name = strings.TrimSpace(name)
	if name == "" {
		return nil, meaningErr("a system name cannot be empty")
	}
	if name == system.Name {
		return nil, nil
	}
	from := system.Name
	system.Name = name
	if err := b.writeSystem(system); err != nil {
		return nil, err
	}
	eventID, err := b.journal(StructuralEvent{
		Kind: EventSystemRenamed, SubjectID: systemID, SubjectLabel: name,
	}, map[string]any{"from": from, "to": name})
	if err != nil {
		return nil, err
	}
	return []int64{eventID}, nil
}

func (b *meaningBatch) describe(systemID string, description *string) error {
	system, err := b.system(systemID)
	if err != nil {
		return err
	}
	if description != nil && strings.TrimSpace(*description) == "" {
		description = nil
	}
	system.Description = description
	return b.writeSystem(system)
}

func (b *meaningBatch) nest(systemID string, parentID *string) ([]int64, error) {
	system, err := b.system(systemID)
	if err != nil {
		return nil, err
	}
	if sameID(system.ParentID, parentID) {
		return nil, nil
	}
	if parentID != nil {
		if _, err := b.system(*parentID); err != nil {
			return nil, err
		}
		if b.isWithin(*parentID, systemID) {
			return nil, meaningErr("cannot nest a system inside itself or one of its own systems")
		}
	}
	from := system.ParentID
	given, err := b.reparent(system, parentID)
	if err != nil {
		return nil, err
	}
	colors := map[string]string{}
	if given != "" {
		colors[systemID] = given
	}
	eventID, err := b.journal(StructuralEvent{
		Kind: EventSystemNested, SubjectID: systemID, SubjectLabel: system.Name,
		ObjectID: stringOf(parentID), ObjectLabel: b.nameOf(parentID),
	}, map[string]any{
		"fromParentId": from, "fromParentName": b.nameOf(from),
		"toParentId": parentID, "toParentName": b.nameOf(parentID),
		"givenColors": colors,
	})
	if err != nil {
		return nil, err
	}
	return []int64{eventID}, nil
}

func (b *meaningBatch) assign(fileIDs []string, systemID string) ([]int64, error) {
	if len(fileIDs) == 0 {
		return nil, meaningErr("assign needs fileIds")
	}
	var target *string
	if systemID != "" {
		if _, err := b.system(systemID); err != nil {
			return nil, err
		}
		target = &systemID
	}
	events := []int64{}
	seen := map[string]bool{}
	for _, fileID := range fileIDs {
		if seen[fileID] {
			continue
		}
		seen[fileID] = true
		var relPath string
		var current sql.NullString
		err := b.tx.QueryRow(`
			SELECT f.rel_path, f.system_id FROM files f JOIN roots r ON r.id = f.root_id
			WHERE f.id = ? AND r.workspace_id = ?`, fileID, b.workspaceID).Scan(&relPath, &current)
		if err == sql.ErrNoRows {
			return nil, meaningErr("file %s is not in this project", fileID)
		}
		if err != nil {
			return nil, err
		}
		from := nullableString(current)
		if sameID(from, target) {
			continue
		}
		if err := b.moveFile(fileID, target); err != nil {
			return nil, err
		}
		eventID, err := b.journal(StructuralEvent{
			Kind: EventFileAssigned, SubjectID: fileID, SubjectLabel: relPath,
			ObjectID: systemID, ObjectLabel: b.nameOf(target),
		}, map[string]any{
			"fromSystemId": from, "fromSystemName": b.nameOf(from),
			"toSystemId": target, "toSystemName": b.nameOf(target),
		})
		if err != nil {
			return nil, err
		}
		events = append(events, eventID)
	}
	return events, nil
}

func (b *meaningBatch) merge(sourceID, intoID string) ([]int64, error) {
	source, err := b.system(sourceID)
	if err != nil {
		return nil, err
	}
	if _, err := b.system(intoID); err != nil {
		return nil, err
	}
	if sourceID == intoID {
		return nil, meaningErr("cannot merge a system into itself")
	}
	if b.isWithin(intoID, sourceID) {
		return nil, meaningErr("cannot merge a system into one of its own systems")
	}
	snapshot := b.describeForUndo(source)
	movedFiles, movedSystems, givenColors, err := b.emptyInto(source, &intoID)
	if err != nil {
		return nil, err
	}
	if err := b.deleteSystem(sourceID); err != nil {
		return nil, err
	}
	snapshot["movedFileIds"] = movedFiles
	snapshot["movedSystemIds"] = movedSystems
	snapshot["givenColors"] = givenColors
	eventID, err := b.journal(StructuralEvent{
		Kind: EventSystemMerged, SubjectID: sourceID, SubjectLabel: source.Name,
		ObjectID: intoID, ObjectLabel: b.nameOf(&intoID),
	}, snapshot)
	if err != nil {
		return nil, err
	}
	return []int64{eventID}, nil
}

func (b *meaningBatch) ungroup(systemID string) ([]int64, error) {
	system, err := b.system(systemID)
	if err != nil {
		return nil, err
	}
	parentID := system.ParentID
	snapshot := b.describeForUndo(system)
	movedFiles, movedSystems, givenColors, err := b.emptyInto(system, parentID)
	if err != nil {
		return nil, err
	}
	if err := b.deleteSystem(systemID); err != nil {
		return nil, err
	}
	snapshot["movedFileIds"] = movedFiles
	snapshot["movedSystemIds"] = movedSystems
	snapshot["givenColors"] = givenColors
	eventID, err := b.journal(StructuralEvent{
		Kind: EventSystemUngrouped, SubjectID: systemID, SubjectLabel: system.Name,
		ObjectID: stringOf(parentID), ObjectLabel: b.nameOf(parentID),
	}, snapshot)
	if err != nil {
		return nil, err
	}
	return []int64{eventID}, nil
}

// ─── Helpers ──────────────────────────────────────────────────────────────────

// closeGaps closes the gaps an edit left behind members that departed a frame
// (layout_reflow.go) and keeps the rows as they were on the edit's journal
// row, so undoing the edit puts the layout back exactly.
func (b *meaningBatch) closeGaps(before map[string]FloorLayout, eventIDs []int64) (map[string]FloorLayout, error) {
	reflow, err := reflowDepartures(b.tx, b.workspaceID, before)
	if err != nil {
		return nil, err
	}
	b.recordLayouts(reflow.after)
	rows := reflow.undoRows()
	if len(rows) == 0 || len(eventIDs) == 0 {
		return reflow.rows, nil
	}
	eventID := eventIDs[len(eventIDs)-1]
	var raw string
	if err := b.tx.QueryRow(`SELECT detail FROM structural_events WHERE id=?`, eventID).Scan(&raw); err != nil {
		return nil, err
	}
	detail := map[string]any{}
	if raw != "" {
		if err := json.Unmarshal([]byte(raw), &detail); err != nil {
			return nil, err
		}
	}
	detail["layoutsBefore"] = rows
	encoded, err := json.Marshal(detail)
	if err != nil {
		return nil, err
	}
	if _, err = b.tx.Exec(`UPDATE structural_events SET detail=? WHERE id=?`, string(encoded), eventID); err != nil {
		return nil, err
	}
	return reflow.rows, nil
}

func (b *meaningBatch) recordLayouts(rows []FloorLayout) {
	if b.layouts == nil {
		b.layouts = map[string]FloorLayout{}
	}
	for _, row := range rows {
		key := layoutKey(row.NodeType, row.NodeID)
		if _, seen := b.layouts[key]; !seen {
			b.layoutOrder = append(b.layoutOrder, key)
		}
		b.layouts[key] = row
	}
}

func (b *meaningBatch) system(id string) (*System, error) {
	if id == "" {
		return nil, meaningErr("systemId is required")
	}
	system, ok := b.systems[id]
	if !ok || isRetiredSystemSource(system.Source) {
		return nil, meaningErr("system %s is not in this project", id)
	}
	return system, nil
}

func (b *meaningBatch) nameOf(id *string) string {
	if id == nil {
		return ""
	}
	if system, ok := b.systems[*id]; ok {
		return system.Name
	}
	return ""
}

// isWithin reports whether candidate is ancestor itself or nested under it.
func (b *meaningBatch) isWithin(candidate, ancestor string) bool {
	seen := map[string]bool{}
	for id := &candidate; id != nil; {
		if *id == ancestor {
			return true
		}
		if seen[*id] {
			return false
		}
		seen[*id] = true
		system, ok := b.systems[*id]
		if !ok {
			return false
		}
		id = system.ParentID
	}
	return false
}

func (b *meaningBatch) writeSystem(system *System) error {
	system.UpdatedAt = b.base.TS
	if _, err := b.tx.Exec(`
		UPDATE systems SET name=?, parent_id=?, source=?, color=?, description=?, depth=?, updated_at=?
		WHERE id=? AND workspace_id=?`,
		system.Name, system.ParentID, system.Source, system.Color, system.Description, system.Depth,
		system.UpdatedAt, system.ID, b.workspaceID); err != nil {
		return err
	}
	b.upserted[system.ID] = true
	return nil
}

// reparent moves a system under a new parent and keeps the depth of its whole
// subtree consistent. Its Floor geometry was measured against the old parent,
// so it is dropped and the renderer places it afresh. A system that leaves
// the one it took its shade from is given a color of its own, returned so the
// journal can take it back on undo.
func (b *meaningBatch) reparent(system *System, parentID *string) (string, error) {
	system.ParentID = parentID
	given := b.giveColor(system)
	if err := b.setDepth(system, b.depthUnder(parentID)); err != nil {
		return "", err
	}
	_, err := b.tx.Exec(`
		DELETE FROM floor_layouts WHERE workspace_id=? AND node_type='system' AND node_id=?`,
		b.workspaceID, system.ID)
	return given, err
}

func (b *meaningBatch) depthUnder(parentID *string) int {
	if parentID == nil {
		return 0
	}
	if parent, ok := b.systems[*parentID]; ok {
		return parent.Depth + 1
	}
	return 0
}

func (b *meaningBatch) setDepth(system *System, depth int) error {
	system.Depth = depth
	if err := b.writeSystem(system); err != nil {
		return err
	}
	for _, child := range b.systems {
		if child.ParentID != nil && *child.ParentID == system.ID && child.ID != system.ID {
			if err := b.setDepth(child, depth+1); err != nil {
				return err
			}
		}
	}
	return nil
}

func (b *meaningBatch) moveFile(fileID string, target *string) error {
	if _, err := b.tx.Exec(`UPDATE files SET system_id=? WHERE id=?`, target, fileID); err != nil {
		return err
	}
	// Geometry measured against the old system is meaningless in the new one.
	if _, err := b.tx.Exec(`
		DELETE FROM floor_layouts
		WHERE workspace_id=? AND node_type='file' AND node_id=?
		  AND containment_kind IN ('root','part_of')
		  AND COALESCE(
			CASE WHEN containment_kind='part_of' AND parent_node_type='system'
			     THEN parent_node_id ELSE '' END, ''
		  ) <> COALESCE(?, '')`,
		b.workspaceID, fileID, target); err != nil {
		return fmt.Errorf("reconcile layout for file %s: %w", fileID, err)
	}
	b.result.Assignments = append(b.result.Assignments, FileAssignmentChange{FileID: fileID, SystemID: target})
	return nil
}

func (b *meaningBatch) systemFileIDs(systemID string) ([]string, error) {
	rows, err := b.tx.Query(`
		SELECT f.id FROM files f JOIN roots r ON r.id = f.root_id
		WHERE f.system_id = ? AND r.workspace_id = ? ORDER BY f.rel_path`, systemID, b.workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	files := []string{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		files = append(files, id)
	}
	return files, rows.Err()
}

// emptyInto moves a system's files and child systems to target (nil = out of
// every system / top level) and reports what moved, for undo.
func (b *meaningBatch) emptyInto(system *System, target *string) ([]string, []string, map[string]string, error) {
	files, err := b.systemFileIDs(system.ID)
	if err != nil {
		return nil, nil, nil, err
	}
	for _, fileID := range files {
		if err := b.moveFile(fileID, target); err != nil {
			return nil, nil, nil, err
		}
	}
	children := []string{}
	for _, child := range b.systems {
		if child.ParentID != nil && *child.ParentID == system.ID {
			children = append(children, child.ID)
		}
	}
	sort.Strings(children)
	colors := map[string]string{}
	for _, childID := range children {
		given, err := b.reparent(b.systems[childID], target)
		if err != nil {
			return nil, nil, nil, err
		}
		if given != "" {
			colors[childID] = given
		}
	}
	return files, children, colors, nil
}

func (b *meaningBatch) deleteSystem(systemID string) error {
	if _, err := b.tx.Exec(`DELETE FROM systems WHERE id=? AND workspace_id=?`, systemID, b.workspaceID); err != nil {
		return err
	}
	delete(b.systems, systemID)
	delete(b.upserted, systemID)
	b.result.DeletedSystemIDs = append(b.result.DeletedSystemIDs, systemID)
	return nil
}

// describeForUndo captures what is needed to bring a removed system back.
func (b *meaningBatch) describeForUndo(system *System) map[string]any {
	return map[string]any{
		"name": system.Name, "source": system.Source, "description": system.Description,
		"parentId": system.ParentID, "parentName": b.nameOf(system.ParentID),
		"color": system.Color, "kind": system.Kind,
	}
}

func (b *meaningBatch) journal(ev StructuralEvent, detail map[string]any) (int64, error) {
	detail["meaning"] = true
	if b.actor.Agent != "" {
		detail["agent"] = b.actor.Agent
	}
	if b.undoing != 0 {
		detail["undoes"] = []int64{b.undoing}
	}
	encoded, err := json.Marshal(detail)
	if err != nil {
		return 0, err
	}
	ev.WorkspaceID = b.base.WorkspaceID
	ev.RootID, ev.Branch = b.base.RootID, b.base.Branch
	ev.TS = b.base.TS
	ev.Actor = b.base.Actor
	ev.SessionID = b.base.SessionID
	ev.Detail = string(encoded)
	id, err := recordStructuralEventTx(b.tx, ev)
	if err == nil {
		ev.ID = id
		b.journaled = append(b.journaled, ev)
	}
	return id, err
}

func optionalID(id *string) *string {
	if id == nil || *id == "" {
		return nil
	}
	return id
}

func sameID(a, b *string) bool {
	if a == nil || b == nil {
		return a == nil && b == nil
	}
	return *a == *b
}

func stringOf(id *string) string {
	if id == nil {
		return ""
	}
	return *id
}

func nullableString(value sql.NullString) *string {
	if !value.Valid || value.String == "" {
		return nil
	}
	s := value.String
	return &s
}
