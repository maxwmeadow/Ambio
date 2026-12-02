package db

import (
	"database/sql"
	"math"
	"sort"
	"time"
)

// A frame closes the gap a departing member leaves, but only among the
// members Ambio placed itself (docs/CANVAS_BEHAVIOR_CONTRACT.md, "World
// geometry and presentation"). Positions you set are never moved.
//
// Every way a member leaves a frame ends here: an agent reparenting,
// ungrouping or deleting it, a file reassigned to another system, a hand drag
// out, or its geometry being forgotten. Each caller snapshots the rows before
// its change and hands the snapshot to reflowDepartures afterwards, inside
// the same transaction, so the frame is never seen with a hole in it and a
// refresh draws exactly what a live client was sent.
//
// The geometry matches the renderer's packing: the same gap
// (FRAME_ITEM_GAP in src/renderer/canvas/frameGeometry.ts) between members
// and inside a frame's edges. The tab's clearance is never recomputed here:
// the members' original top-left already sits clear of it, and that point is
// the anchor everything closes toward, as in "Containment shrinks inward".

// frameItemGap is FRAME_ITEM_GAP: the clearance between two members of a
// frame and between a member and the frame's edge, in the frame's content
// units.
const frameItemGap = 12

// reflowTolerance absorbs the float noise saved positions carry (34.8 versus
// 34.800000000000004) when ordering and comparing them.
const reflowTolerance = 0.5

type layoutReflow struct {
	// before holds each row the reflow changed, as it was; after, as it is now.
	before []FloorLayout
	after  []FloorLayout
	// departed holds the rows of the members that left, as they were.
	departed []FloorLayout
	// rows is every row as it is after the reflow, so a batch of edits can
	// use it as the next edit's snapshot instead of reading the table again.
	rows map[string]FloorLayout
}

// undoRows is what Undo needs to put the layout back exactly: where the
// departed members were and everything the reflow moved or shrank.
func (r layoutReflow) undoRows() []FloorLayout {
	return append(append([]FloorLayout{}, r.departed...), r.before...)
}

func loadLayoutRows(tx *sql.Tx, workspaceID string) (map[string]FloorLayout, error) {
	rows, err := GetFloorLayouts(tx, workspaceID)
	if err != nil {
		return nil, err
	}
	byKey := make(map[string]FloorLayout, len(rows))
	for _, row := range rows {
		byKey[layoutKey(row.NodeType, row.NodeID)] = row
	}
	return byKey, nil
}

func parentKeyOf(row FloorLayout) string {
	if row.ParentNodeID == nil || row.ParentNodeType == nil {
		return ""
	}
	return layoutKey(*row.ParentNodeType, *row.ParentNodeID)
}

// footprint is a member's box in its frame's content space.
type footprint struct{ x, y, w, h float64 }

func footprintOf(row FloorLayout) footprint {
	scale := row.Scale
	if scale <= 0 {
		scale = 1
	}
	return footprint{row.PositionX, row.PositionY, row.Width * scale, row.Height * scale}
}

// clear reports whether two boxes keep at least the gap between them.
func (a footprint) clear(b footprint) bool {
	gap := frameItemGap - reflowTolerance
	return a.x+a.w+gap <= b.x || b.x+b.w+gap <= a.x ||
		a.y+a.h+gap <= b.y || b.y+b.h+gap <= a.y
}

// readsBefore is reading order: by row, then left to right.
func readsBefore(ax, ay, bx, by float64) bool {
	if math.Abs(ay-by) > reflowTolerance {
		return ay < by
	}
	return ax < bx-reflowTolerance
}

// reflowDepartures closes the gaps left by every member that left a frame
// between the snapshot and now, then tightens each frame and its ancestors.
func reflowDepartures(tx *sql.Tx, workspaceID string, before map[string]FloorLayout) (layoutReflow, error) {
	after, err := loadLayoutRows(tx, workspaceID)
	if err != nil {
		return layoutReflow{}, err
	}
	// The frames members left, with where each member was in it.
	departed := map[string][]footprint{}
	result := layoutReflow{rows: after}
	beforeKeys := make([]string, 0, len(before))
	for key := range before {
		beforeKeys = append(beforeKeys, key)
	}
	sort.Strings(beforeKeys)
	for _, key := range beforeKeys {
		was := before[key]
		from := parentKeyOf(was)
		if from == "" {
			continue
		}
		if now, ok := after[key]; ok && parentKeyOf(now) == from {
			continue
		}
		departed[from] = append(departed[from], footprintOf(was))
		result.departed = append(result.departed, was)
	}
	if len(departed) == 0 {
		return result, nil
	}
	frames := make([]string, 0, len(departed))
	for frame := range departed {
		frames = append(frames, frame)
	}
	sort.Strings(frames)

	original := map[string]FloorLayout{}
	touch := func(row FloorLayout) {
		key := layoutKey(row.NodeType, row.NodeID)
		if _, seen := original[key]; !seen {
			original[key] = after[key]
		}
		after[key] = row
	}
	for _, frame := range frames {
		closeUpFrom(after, frame, departed[frame], touch)
	}

	now := time.Now().UnixMilli()
	keys := make([]string, 0, len(original))
	for key := range original {
		keys = append(keys, key)
	}
	sort.Strings(keys)
	for _, key := range keys {
		was, row := original[key], after[key]
		if was.PositionX == row.PositionX && was.PositionY == row.PositionY &&
			was.Width == row.Width && was.Height == row.Height {
			continue
		}
		row.UpdatedAt = now
		if _, err := tx.Exec(`
			UPDATE floor_layouts SET position_x=?, position_y=?, width=?, height=?, updated_at=?
			WHERE workspace_id=? AND node_type=? AND node_id=?`,
			row.PositionX, row.PositionY, row.Width, row.Height, now,
			workspaceID, row.NodeType, row.NodeID); err != nil {
			return layoutReflow{}, err
		}
		result.before = append(result.before, was)
		result.after = append(result.after, row)
	}
	return result, nil
}

// closeUpFrom closes the gap in one frame and walks up its ancestors while
// each frame keeps tightening. A frame you sized by hand keeps its size, and
// the walk stops there: nothing above it changed.
func closeUpFrom(rows map[string]FloorLayout, frameKey string, gone []footprint, touch func(FloorLayout)) {
	for depth := 0; frameKey != "" && depth < 64; depth++ {
		frame, exists := rows[frameKey]
		members := membersOf(rows, frameKey)
		slideAutoMembers(members, gone, touch)
		if !exists || frame.PlacedBy != PlacedByAuto {
			return
		}
		shrunk, ok := shrinkToFit(frame, members)
		if !ok {
			return
		}
		touch(shrunk)
		// The frame's own box got smaller, which is a gap among its siblings.
		gone = []footprint{footprintOf(frame)}
		frameKey = parentKeyOf(frame)
	}
}

func membersOf(rows map[string]FloorLayout, frameKey string) []*FloorLayout {
	members := []*FloorLayout{}
	keys := make([]string, 0)
	for key, row := range rows {
		if parentKeyOf(row) == frameKey {
			keys = append(keys, key)
		}
	}
	sort.Strings(keys)
	for _, key := range keys {
		row := rows[key]
		members = append(members, &row)
	}
	return members
}

// slideAutoMembers moves each member Ambio placed back into the earliest free
// spot in reading order, never past the member before it and never forward.
// Spots are the anchor and the places one gap right of or below another
// member, so members pack the way a fresh layout packs them. The frame's
// current width bounds a row, so a reflow never widens the frame.
func slideAutoMembers(members []*FloorLayout, gone []footprint, touch func(FloorLayout)) {
	if len(members) == 0 {
		return
	}
	// The anchor is the members' top-left as it was, departed ones included:
	// it already sits clear of the frame's tab.
	anchorX, anchorY, right := math.Inf(1), math.Inf(1), math.Inf(-1)
	for _, box := range append(footprintsOf(members), gone...) {
		anchorX = math.Min(anchorX, box.x)
		anchorY = math.Min(anchorY, box.y)
		right = math.Max(right, box.x+box.w)
	}

	order := append([]*FloorLayout(nil), members...)
	sort.SliceStable(order, func(i, j int) bool {
		return readsBefore(order[i].PositionX, order[i].PositionY, order[j].PositionX, order[j].PositionY)
	})
	var previous *FloorLayout
	for _, member := range order {
		if member.PlacedBy != PlacedByAuto {
			continue
		}
		box := footprintOf(*member)
		fits := func(x, y float64) bool {
			if x < anchorX-reflowTolerance || y < anchorY-reflowTolerance || x+box.w > right+reflowTolerance {
				return false
			}
			candidate := footprint{x, y, box.w, box.h}
			for _, other := range members {
				if other != member && !candidate.clear(footprintOf(*other)) {
					return false
				}
			}
			return true
		}
		bestX, bestY := member.PositionX, member.PositionY
		consider := func(x, y float64) {
			if !readsBefore(x, y, bestX, bestY) {
				return
			}
			if previous != nil && readsBefore(x, y, previous.PositionX, previous.PositionY) {
				return
			}
			if fits(x, y) {
				bestX, bestY = x, y
			}
		}
		consider(anchorX, anchorY)
		for _, other := range members {
			if other == member {
				continue
			}
			o := footprintOf(*other)
			consider(o.x+o.w+frameItemGap, o.y)
			consider(o.x, o.y+o.h+frameItemGap)
			consider(anchorX, o.y+o.h+frameItemGap)
		}
		if bestX != member.PositionX || bestY != member.PositionY {
			member.PositionX, member.PositionY = bestX, bestY
			touch(*member)
		}
		previous = member
	}
}

func footprintsOf(members []*FloorLayout) []footprint {
	boxes := make([]footprint, 0, len(members))
	for _, member := range members {
		boxes = append(boxes, footprintOf(*member))
	}
	return boxes
}

// shrinkToFit tightens a frame around what it still holds, keeping its corner
// and its members where they are: it is anchored at the members' top-left, so
// only the right and bottom edges come in. A frame never grows here, and an
// empty one keeps its size.
func shrinkToFit(frame FloorLayout, members []*FloorLayout) (FloorLayout, bool) {
	if len(members) == 0 {
		return frame, false
	}
	interior := frame.InteriorScale
	if interior <= 0 {
		interior = 1
	}
	right, bottom := 0.0, 0.0
	for _, box := range footprintsOf(members) {
		right = math.Max(right, box.x+box.w)
		bottom = math.Max(bottom, box.y+box.h)
	}
	width := math.Min(frame.Width, right*interior+frameItemGap)
	height := math.Min(frame.Height, bottom*interior+frameItemGap)
	if frame.Width-width < reflowTolerance && frame.Height-height < reflowTolerance {
		return frame, false
	}
	frame.Width, frame.Height = width, height
	return frame, true
}

// restoreLayoutRows writes rows back exactly as they were, for Undo. Rows for
// nodes that no longer exist are skipped.
func restoreLayoutRows(tx *sql.Tx, workspaceID string, rows []FloorLayout) ([]FloorLayout, error) {
	restored := []FloorLayout{}
	now := time.Now().UnixMilli()
	for _, row := range rows {
		if ok, err := nodeBelongsToWorkspace(tx, workspaceID, row.NodeType, row.NodeID); err != nil {
			return nil, err
		} else if !ok {
			continue
		}
		if row.ParentNodeID != nil && row.ParentNodeType != nil {
			if ok, err := nodeBelongsToWorkspace(tx, workspaceID, *row.ParentNodeType, *row.ParentNodeID); err != nil {
				return nil, err
			} else if !ok {
				continue
			}
		}
		if row.PlacedBy == "" {
			row.PlacedBy = PlacedByHand
		}
		if row.InteriorScale <= 0 {
			row.InteriorScale = 1
		}
		row.WorkspaceID, row.UpdatedAt = workspaceID, now
		if _, err := tx.Exec(`
			INSERT INTO floor_layouts
			(workspace_id,node_id,node_type,parent_node_id,parent_node_type,containment_kind,position_x,position_y,width,height,scale,interior_scale,updated_at,placed_by)
			VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)
			ON CONFLICT(workspace_id,node_type,node_id) DO UPDATE SET
			parent_node_id=excluded.parent_node_id, parent_node_type=excluded.parent_node_type,
			containment_kind=excluded.containment_kind, position_x=excluded.position_x,
			position_y=excluded.position_y, width=excluded.width, height=excluded.height,
			scale=excluded.scale, interior_scale=excluded.interior_scale,
			updated_at=excluded.updated_at, placed_by=excluded.placed_by`,
			workspaceID, row.NodeID, row.NodeType, row.ParentNodeID, row.ParentNodeType,
			row.ContainmentKind, row.PositionX, row.PositionY, row.Width, row.Height, row.Scale,
			row.InteriorScale, now, row.PlacedBy); err != nil {
			return nil, err
		}
		restored = append(restored, row)
	}
	return restored, nil
}
