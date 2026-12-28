package db

import (
	"database/sql"
	"fmt"
	"strings"
	"time"
)

// FloorLayout is visual geometry only. It must never be used as the semantic
// owner of a file or subsystem.
type FloorLayout struct {
	WorkspaceID     string  `json:"workspaceId"`
	NodeID          string  `json:"nodeId"`
	NodeType        string  `json:"nodeType"`
	ParentNodeID    *string `json:"parentNodeId"`
	ParentNodeType  *string `json:"parentNodeType"`
	ContainmentKind string  `json:"containmentKind"`
	PositionX       float64 `json:"positionX"`
	PositionY       float64 `json:"positionY"`
	Width           float64 `json:"width"`
	Height          float64 `json:"height"`
	Scale           float64 `json:"scale"`
	// InteriorScale compresses this frame's CONTENTS without touching its own
	// rendered size. Zero from a legacy/partial client is normalized to 1.
	InteriorScale float64 `json:"interiorScale"`
	UpdatedAt     int64   `json:"updatedAt"`
	// PlacedBy says who set this position and size: PlacedByHand or
	// PlacedByAuto. Only Ambio's placements close up when a member leaves a
	// frame (layout_reflow.go). Empty from an older client means hand, so a
	// write that does not say never lets Ambio move what it wrote.
	PlacedBy string `json:"placedBy"`
}

const (
	PlacedByHand = "hand"
	PlacedByAuto = "auto"
)

type FloorLayoutBatchResult struct {
	Revision int64         `json:"revision"`
	Layouts  []FloorLayout `json:"layouts"`
	// ReflowedBefore holds the rows a departure in this batch moved or shrank,
	// as they were before, so the writer's Undo can put them back exactly.
	// Their new state is in Layouts.
	ReflowedBefore []FloorLayout `json:"reflowedBefore,omitempty"`
	// Skipped are rows not saved because what they are about, or the frame
	// they name, is gone. Layouts carries the saved row of any that has one.
	Skipped []FloorLayoutRef `json:"skipped,omitempty"`
}

func GetFloorLayouts(db Reader, workspaceID string) ([]FloorLayout, error) {
	rows, err := db.Query(`
		SELECT workspace_id, node_id, node_type, parent_node_id, parent_node_type,
		       containment_kind, position_x, position_y, width, height, scale,
		       interior_scale, updated_at, placed_by
		FROM floor_layouts WHERE workspace_id=?`, workspaceID)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	result := make([]FloorLayout, 0)
	for rows.Next() {
		var layout FloorLayout
		if err := rows.Scan(&layout.WorkspaceID, &layout.NodeID, &layout.NodeType,
			&layout.ParentNodeID, &layout.ParentNodeType, &layout.ContainmentKind,
			&layout.PositionX, &layout.PositionY, &layout.Width, &layout.Height,
			&layout.Scale, &layout.InteriorScale, &layout.UpdatedAt, &layout.PlacedBy); err != nil {
			return nil, err
		}
		result = append(result, layout)
	}
	return result, rows.Err()
}

func layoutKey(nodeType, nodeID string) string { return nodeType + ":" + nodeID }

func nodeBelongsToWorkspace(tx *sql.Tx, workspaceID, nodeType, nodeID string) (bool, error) {
	var exists int
	var err error
	switch nodeType {
	case "system":
		err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM systems WHERE workspace_id=? AND id=?)`, workspaceID, nodeID).Scan(&exists)
	case "note":
		if !strings.HasPrefix(nodeID, "note:") {
			return false, nil
		}
		err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM annotations WHERE workspace_id=? AND id=? AND kind='note' AND sheet_id IS NULL)`, workspaceID, strings.TrimPrefix(nodeID, "note:")).Scan(&exists)
	case "file":
		err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM files f JOIN roots r ON r.id=f.root_id WHERE r.workspace_id=? AND f.id=?)`, workspaceID, nodeID).Scan(&exists)
	case "infra":
		err = tx.QueryRow(`SELECT EXISTS(SELECT 1 FROM infra_nodes WHERE workspace_id=? AND id=?)`, workspaceID, nodeID).Scan(&exists)
	default:
		return false, fmt.Errorf("unsupported node type %q", nodeType)
	}
	return exists == 1, err
}

// ApplyFloorLayoutBatch validates and commits an entire group transform in one
// transaction so collaborators never observe half of a reparent/resize.
// FloorLayoutRef names a layout row without carrying its geometry, which is
// all a removal needs.
type FloorLayoutRef struct {
	NodeID   string `json:"nodeId"`
	NodeType string `json:"nodeType"`
}

// RemoveFloorLayouts forgets authored geometry for these nodes.
//
// Forgetting is a real operation, not an absence of one: a node with no layout
// row is one the renderer is free to place, which is exactly what "send it back
// to the unsorted bin" means. Writing a row can express placement; only a
// removal can express its withdrawal.
func RemoveFloorLayouts(database *sql.DB, workspaceID string, refs []FloorLayoutRef) error {
	if len(refs) == 0 {
		return nil
	}
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	before, err := loadLayoutRows(tx, workspaceID)
	if err != nil {
		return err
	}
	for _, ref := range refs {
		if _, err := tx.Exec(
			`DELETE FROM floor_layouts WHERE workspace_id=? AND node_type=? AND node_id=?`,
			workspaceID, ref.NodeType, ref.NodeID,
		); err != nil {
			return fmt.Errorf("remove layout %s/%s: %w", ref.NodeType, ref.NodeID, err)
		}
	}
	if _, err := reflowDepartures(tx, workspaceID, before); err != nil {
		return err
	}
	if err := bumpFloorLayoutRevisionTx(tx, workspaceID); err != nil {
		return err
	}
	return tx.Commit()
}

//
// A row about something that went while the save was on its way (an agent
// deleted the system it was in, say) is skipped and the rest are saved: one
// removal must not cost everybody else's places. Skipped names those rows.
func ApplyFloorLayoutBatch(db *sql.DB, workspaceID string, updates []FloorLayout) (*FloorLayoutBatchResult, error) {
	if len(updates) == 0 {
		return nil, fmt.Errorf("at least one layout is required")
	}
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	updates, skipped, err := splitGoneLayouts(tx, workspaceID, updates)
	if err != nil {
		return nil, err
	}
	result, err := applyFloorLayoutBatch(tx, workspaceID, updates)
	if err != nil {
		return nil, err
	}
	result.Skipped = skipped
	if len(skipped) > 0 {
		saved, err := loadLayoutRows(tx, workspaceID)
		if err != nil {
			return nil, err
		}
		for _, ref := range skipped {
			if row, ok := saved[layoutKey(ref.NodeType, ref.NodeID)]; ok {
				result.Layouts = append(result.Layouts, row)
			}
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return result, nil
}

// splitGoneLayouts takes out the rows whose node, or the frame they sit in, is
// no longer on the map.
func splitGoneLayouts(tx *sql.Tx, workspaceID string, updates []FloorLayout) ([]FloorLayout, []FloorLayoutRef, error) {
	here := map[string]bool{}
	exists := func(nodeType, nodeID string) (bool, error) {
		key := layoutKey(nodeType, nodeID)
		if known, ok := here[key]; ok {
			return known, nil
		}
		ok, err := nodeBelongsToWorkspace(tx, workspaceID, nodeType, nodeID)
		here[key] = ok
		return ok, err
	}
	kept, skipped := make([]FloorLayout, 0, len(updates)), []FloorLayoutRef{}
	for _, u := range updates {
		ok, err := exists(u.NodeType, u.NodeID)
		if err == nil && ok && u.ParentNodeID != nil && u.ParentNodeType != nil {
			// What cannot be a frame at all is refused with the batch, below.
			if *u.ParentNodeType == "system" || *u.ParentNodeType == "infra" {
				ok, err = exists(*u.ParentNodeType, *u.ParentNodeID)
			}
		}
		if err != nil {
			return nil, nil, err
		}
		if ok {
			kept = append(kept, u)
		} else {
			skipped = append(skipped, FloorLayoutRef{NodeID: u.NodeID, NodeType: u.NodeType})
		}
	}
	return kept, skipped, nil
}

func applyFloorLayoutBatch(tx *sql.Tx, workspaceID string, updates []FloorLayout) (*FloorLayoutBatchResult, error) {
	before, err := loadLayoutRows(tx, workspaceID)
	if err != nil {
		return nil, err
	}
	parents := make(map[string]string)
	rows, err := tx.Query(`SELECT node_type, node_id, parent_node_type, parent_node_id FROM floor_layouts WHERE workspace_id=?`, workspaceID)
	if err != nil {
		return nil, err
	}
	for rows.Next() {
		var nodeType, nodeID string
		var parentType, parentID *string
		if err := rows.Scan(&nodeType, &nodeID, &parentType, &parentID); err != nil {
			rows.Close()
			return nil, err
		}
		if parentType != nil && parentID != nil {
			parents[layoutKey(nodeType, nodeID)] = layoutKey(*parentType, *parentID)
		}
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}

	now := time.Now().UnixMilli()
	seen := make(map[string]bool)
	for i := range updates {
		u := &updates[i]
		u.WorkspaceID = workspaceID
		u.UpdatedAt = now
		key := layoutKey(u.NodeType, u.NodeID)
		if seen[key] {
			return nil, fmt.Errorf("duplicate layout %s", key)
		}
		seen[key] = true
		// A client that predates interior compression omits the field entirely,
		// which decodes as 0. Treat that as "no compression" rather than
		// rejecting the write, so old and new clients can share a workspace.
		if u.InteriorScale == 0 {
			u.InteriorScale = 1
		}
		switch u.PlacedBy {
		case "":
			u.PlacedBy = PlacedByHand
		case PlacedByHand, PlacedByAuto:
		default:
			return nil, fmt.Errorf("invalid placedBy %q for %s", u.PlacedBy, key)
		}
		if u.Width <= 0 || u.Height <= 0 || u.Scale <= 0 || u.InteriorScale <= 0 {
			return nil, fmt.Errorf("invalid geometry for %s", key)
		}
		if ok, err := nodeBelongsToWorkspace(tx, workspaceID, u.NodeType, u.NodeID); err != nil || !ok {
			if err != nil {
				return nil, err
			}
			return nil, fmt.Errorf("node %s does not belong to workspace", key)
		}
		if u.ParentNodeID == nil || u.ParentNodeType == nil {
			u.ParentNodeID, u.ParentNodeType = nil, nil
			u.ContainmentKind = "root"
			delete(parents, key)
			continue
		}
		if *u.ParentNodeType != "system" && *u.ParentNodeType != "infra" {
			return nil, fmt.Errorf("%s cannot be a frame", *u.ParentNodeType)
		}
		if ok, err := nodeBelongsToWorkspace(tx, workspaceID, *u.ParentNodeType, *u.ParentNodeID); err != nil || !ok {
			if err != nil {
				return nil, err
			}
			return nil, fmt.Errorf("parent %s:%s does not belong to workspace", *u.ParentNodeType, *u.ParentNodeID)
		}
		if *u.ParentNodeType == "infra" {
			var category string
			if err := tx.QueryRow(`SELECT category FROM infra_nodes WHERE workspace_id=? AND id=?`, workspaceID, *u.ParentNodeID).Scan(&category); err != nil {
				return nil, err
			}
			if category != "platform" {
				return nil, fmt.Errorf("infra category %q cannot host nodes", category)
			}
			u.ContainmentKind = "hosted_by"
		} else {
			u.ContainmentKind = "part_of"
		}
		parents[key] = layoutKey(*u.ParentNodeType, *u.ParentNodeID)
	}

	for key := range seen {
		visited := map[string]bool{key: true}
		for parent := parents[key]; parent != ""; parent = parents[parent] {
			if visited[parent] {
				return nil, fmt.Errorf("layout cycle involving %s", key)
			}
			visited[parent] = true
		}
	}

	for _, u := range updates {
		// Floor containment is a coordinate-frame relationship only. Semantic file
		// ownership and system hierarchy are changed through explicit graph mutations,
		// never as a side effect of tidy, resize, or generated layout persistence.
		_, err = tx.Exec(`
			INSERT INTO floor_layouts
			(workspace_id,node_id,node_type,parent_node_id,parent_node_type,containment_kind,position_x,position_y,width,height,scale,interior_scale,updated_at,placed_by)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
			ON CONFLICT(workspace_id,node_type,node_id) DO UPDATE SET
			parent_node_id=excluded.parent_node_id, parent_node_type=excluded.parent_node_type,
			containment_kind=excluded.containment_kind, position_x=excluded.position_x,
			position_y=excluded.position_y, width=excluded.width, height=excluded.height,
			scale=excluded.scale, interior_scale=excluded.interior_scale,
			updated_at=excluded.updated_at, placed_by=excluded.placed_by`,
			workspaceID, u.NodeID, u.NodeType, u.ParentNodeID, u.ParentNodeType,
			u.ContainmentKind, u.PositionX, u.PositionY, u.Width, u.Height, u.Scale,
			u.InteriorScale, now, u.PlacedBy)
		if err != nil {
			return nil, err
		}
	}
	// A member that left a frame leaves a gap among the members Ambio placed;
	// close it in the same transaction, so nobody ever sees the hole.
	reflow, err := reflowDepartures(tx, workspaceID, before)
	if err != nil {
		return nil, err
	}
	written := make(map[string]int, len(updates))
	for i, u := range updates {
		written[layoutKey(u.NodeType, u.NodeID)] = i
	}
	for _, row := range reflow.after {
		if i, ok := written[layoutKey(row.NodeType, row.NodeID)]; ok {
			updates[i] = row
		} else {
			updates = append(updates, row)
		}
	}
	_, err = tx.Exec(`INSERT INTO floor_layout_revisions(workspace_id,revision) VALUES(?,1)
		ON CONFLICT(workspace_id) DO UPDATE SET revision=revision+1`, workspaceID)
	if err != nil {
		return nil, err
	}
	var revision int64
	if err := tx.QueryRow(`SELECT revision FROM floor_layout_revisions WHERE workspace_id=?`, workspaceID).Scan(&revision); err != nil {
		return nil, err
	}
	return &FloorLayoutBatchResult{Revision: revision, Layouts: updates, ReflowedBefore: reflow.before}, nil
}
