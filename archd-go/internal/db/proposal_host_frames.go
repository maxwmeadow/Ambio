package db

import (
	"database/sql"
	"math"
)

// Spacing the canvas uses inside a frame, between top-level frames, and under
// a frame's title (src/renderer/canvas/frameGeometry.ts).
const (
	hostFrameGap      = 12.0
	hostFrameRootGap  = 96.0
	hostFrameTitleGap = 48.0
	hostFrameMinWidth = 320.0
	hostFrameMinHigh  = 220.0
)

// ProposalHostFrame is a host frame as the review canvas draws it. Review
// computes these frames rather than storing them with the proposal, so an
// approval carries them and the live map opens with the frames the reviewer
// saw. Position is in the enclosing host's frame, or the open canvas.
type ProposalHostFrame struct {
	HostID        string  `json:"hostId"`
	ParentHostID  string  `json:"parentHostId"`
	PositionX     float64 `json:"positionX"`
	PositionY     float64 `json:"positionY"`
	Width         float64 `json:"width"`
	Height        float64 `json:"height"`
	Scale         float64 `json:"scale"`
	InteriorScale float64 `json:"interiorScale"`
}

type hostRect struct{ x, y, width, height float64 }

func (a hostRect) overlaps(b hostRect) bool {
	const touch = 0.5
	return a.x+touch < b.x+b.width && b.x+touch < a.x+a.width && a.y+touch < b.y+b.height && b.y+touch < a.y+a.height
}

// boundsOf returns the box around rects; ok is false when there are none.
func boundsOf(rects []hostRect) (box hostRect, ok bool) {
	if len(rects) == 0 {
		return hostRect{}, false
	}
	left, top, right, bottom := math.Inf(1), math.Inf(1), math.Inf(-1), math.Inf(-1)
	for _, r := range rects {
		left, top = math.Min(left, r.x), math.Min(top, r.y)
		right, bottom = math.Max(right, r.x+r.width), math.Max(bottom, r.y+r.height)
	}
	return hostRect{left, top, right - left, bottom - top}, true
}

func anyOverlap(rect hostRect, others []hostRect) bool {
	for _, other := range others {
		if rect.overlaps(other) {
			return true
		}
	}
	return false
}

func hostRects(tx *sql.Tx, query string, args ...any) ([]hostRect, error) {
	rows, err := tx.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []hostRect
	for rows.Next() {
		var r hostRect
		if err := rows.Scan(&r.x, &r.y, &r.width, &r.height); err != nil {
			return nil, err
		}
		out = append(out, r)
	}
	return out, rows.Err()
}

// reviewHostPlacement writes the host frames of one proposal's approved
// systems. Host and system are saved in the same transaction: a confirmed host
// with no saved frame is one the live Floor may fill from folder evidence, and
// that evidence knows nothing of what the review decided.
type reviewHostPlacement struct {
	tx          *sql.Tx
	workspaceID string
	proposalID  string
	revision    int
	frames      map[string]ProposalHostFrame
}

func newReviewHostPlacement(tx *sql.Tx, workspaceID, proposalID string, revision int, frames []ProposalHostFrame) *reviewHostPlacement {
	p := &reviewHostPlacement{tx: tx, workspaceID: workspaceID, proposalID: proposalID, revision: revision, frames: map[string]ProposalHostFrame{}}
	for _, frame := range frames {
		valid := frame.Width > 0 && frame.Height > 0 && frame.Scale > 0 && frame.InteriorScale > 0
		for _, value := range []float64{frame.PositionX, frame.PositionY, frame.Width, frame.Height, frame.Scale, frame.InteriorScale} {
			valid = valid && !math.IsNaN(value) && !math.IsInf(value, 0)
		}
		if valid {
			p.frames[frame.HostID] = frame
		}
	}
	return p
}

// reviewed returns the boxes this proposal places directly in a host ("" for
// the open canvas), leaving out what was sent back.
func (p *reviewHostPlacement) reviewed(hostID string) ([]hostRect, error) {
	return hostRects(p.tx, `
		SELECT l.position_x,l.position_y,l.width*l.scale,l.height*l.scale
		FROM architecture_proposal_layouts l
		JOIN architecture_proposal_systems s ON s.proposal_id=l.proposal_id AND s.revision=l.revision AND s.system_key=l.node_key
		WHERE l.proposal_id=? AND l.revision=? AND l.node_type='system' AND s.parent_ref_type='scope' AND s.host_ref_id=? AND s.decision!='rejected'`,
		p.proposalID, p.revision, hostID)
}

const fromThisProposal = `node_id IN (SELECT materialized_system_id FROM architecture_proposal_systems WHERE proposal_id=? AND materialized_system_id IS NOT NULL)`

// others returns what a host already holds that this proposal did not put
// there; inner is the host of the chain that sits directly inside it.
func (p *reviewHostPlacement) others(hostID, inner string) ([]hostRect, error) {
	return hostRects(p.tx, `SELECT position_x,position_y,width*scale,height*scale FROM floor_layouts
		WHERE workspace_id=? AND parent_node_type='infra' AND parent_node_id=? AND node_id!=? AND NOT `+fromThisProposal,
		p.workspaceID, hostID, inner, p.proposalID)
}

// roots returns every other box on the open canvas: saved ones, and the ones
// this review will still add beside its hosts.
func (p *reviewHostPlacement) roots(hostID string) ([]hostRect, error) {
	saved, err := hostRects(p.tx, `SELECT position_x,position_y,width*scale,height*scale FROM floor_layouts
		WHERE workspace_id=? AND parent_node_id IS NULL AND node_id!=?`, p.workspaceID, hostID)
	if err != nil {
		return nil, err
	}
	reviewed, err := p.reviewed("")
	return append(saved, reviewed...), err
}

type savedHostFrame struct {
	rect                 hostRect
	scale, interiorScale float64
	parentID             sql.NullString
	placedBy             string
}

func (p *reviewHostPlacement) saved(hostID string) (*savedHostFrame, error) {
	var row savedHostFrame
	err := p.tx.QueryRow(`SELECT position_x,position_y,width*scale,height*scale,scale,interior_scale,parent_node_id,placed_by FROM floor_layouts WHERE workspace_id=? AND node_type='infra' AND node_id=?`, p.workspaceID, hostID).
		Scan(&row.rect.x, &row.rect.y, &row.rect.width, &row.rect.height, &row.scale, &row.interiorScale, &row.parentID, &row.placedBy)
	if err == sql.ErrNoRows {
		return nil, nil
	}
	return &row, err
}

func (p *reviewHostPlacement) save(hostID string, frame ProposalHostFrame, now int64) error {
	var parentID, parentType any
	containment := "root"
	if frame.ParentHostID != "" {
		parentID, parentType, containment = frame.ParentHostID, "infra", "hosted_by"
	}
	_, err := p.tx.Exec(`INSERT INTO floor_layouts(workspace_id,node_id,node_type,parent_node_id,parent_node_type,containment_kind,position_x,position_y,width,height,scale,interior_scale,updated_at,placed_by)
		VALUES(?,?,'infra',?,?,?,?,?,?,?,?,?,?,'auto')
		ON CONFLICT(workspace_id,node_type,node_id) DO UPDATE SET parent_node_id=excluded.parent_node_id,parent_node_type=excluded.parent_node_type,containment_kind=excluded.containment_kind,position_x=excluded.position_x,position_y=excluded.position_y,width=excluded.width,height=excluded.height,scale=excluded.scale,interior_scale=excluded.interior_scale,updated_at=excluded.updated_at,placed_by=excluded.placed_by`,
		p.workspaceID, hostID, parentID, parentType, containment, frame.PositionX, frame.PositionY, frame.Width, frame.Height, frame.Scale, frame.InteriorScale, now)
	return err
}

// place saves the frames of a host and the platforms that run it, innermost
// first, and returns how far the proposal's systems move down inside the host
// to stay clear of what it already held.
func (p *reviewHostPlacement) place(chain []string, now int64) (shiftY float64, err error) {
	inner := ""
	for i, hostID := range chain {
		outer := ""
		if i+1 < len(chain) {
			outer = chain[i+1]
		}
		shift, err := p.placeOne(hostID, inner, outer, now)
		if err != nil {
			return 0, err
		}
		if i == 0 {
			shiftY = shift
		}
		inner = hostID
	}
	return shiftY, nil
}

func (p *reviewHostPlacement) placeOne(hostID, inner, outer string, now int64) (float64, error) {
	saved, err := p.saved(hostID)
	if err != nil {
		return 0, err
	}
	held, err := p.reviewed(hostID)
	if err != nil {
		return 0, err
	}
	others, err := p.others(hostID, inner)
	if err != nil {
		return 0, err
	}
	if saved != nil && (saved.placedBy == PlacedByHand || len(others) > 0) {
		// Someone already arranged this host: keep its place and what it holds,
		// and put the reviewed systems below that when they would land on it.
		shift := 0.0
		if group, ok := boundsOf(held); ok && len(others) > 0 && anyOverlapWithin(held, others) {
			occupied, _ := boundsOf(others)
			shift = occupied.y + occupied.height + hostFrameGap - group.y
		}
		return shift, p.growSaved(hostID, saved, held, others, shift, now)
	}
	if inner != "" {
		innerFrame, err := p.saved(inner)
		if err != nil {
			return 0, err
		}
		if innerFrame != nil && innerFrame.parentID.String == hostID {
			held = append(held, innerFrame.rect)
		} else if innerFrame != nil {
			// A container saved on its own moves into the platform that runs it.
			top := hostFrameTitleGap
			if box, ok := boundsOf(held); ok {
				top = box.y + box.height + hostFrameGap
			}
			if _, err := p.tx.Exec(`UPDATE floor_layouts SET parent_node_id=?,parent_node_type='infra',containment_kind='hosted_by',position_x=?,position_y=?,updated_at=? WHERE workspace_id=? AND node_type='infra' AND node_id=?`,
				hostID, hostFrameGap, top, now, p.workspaceID, inner); err != nil {
				return 0, err
			}
			held = append(held, hostRect{hostFrameGap, top, innerFrame.rect.width, innerFrame.rect.height})
		}
	}
	frame, drawn := p.frames[hostID]
	if saved != nil && !drawn {
		return 0, p.growSaved(hostID, saved, held, nil, 0, now)
	}
	if !drawn || frame.ParentHostID != outer {
		frame = ProposalHostFrame{Scale: 1, InteriorScale: 1, Width: hostFrameMinWidth, Height: hostFrameMinHigh, ParentHostID: outer, PositionX: hostFrameGap, PositionY: hostFrameTitleGap}
		if box, ok := boundsOf(held); ok {
			frame.Width = math.Max(frame.Width, box.x+box.width+hostFrameGap)
			frame.Height = math.Max(frame.Height, box.y+box.height+hostFrameGap)
		}
		drawn = false
	}
	var siblings []hostRect
	if outer == "" {
		siblings, err = p.roots(hostID)
	} else if siblings, err = p.reviewed(outer); err == nil {
		var beside []hostRect
		beside, err = p.others(outer, hostID)
		siblings = append(siblings, beside...)
	}
	if err != nil {
		return 0, err
	}
	rect := hostRect{frame.PositionX, frame.PositionY, frame.Width * frame.Scale, frame.Height * frame.Scale}
	if !drawn || anyOverlap(rect, siblings) {
		if box, ok := boundsOf(siblings); ok {
			gap := hostFrameGap
			if outer == "" {
				gap = hostFrameRootGap
			}
			frame.PositionX, frame.PositionY = box.x, box.y+box.height+gap
		} else if outer == "" {
			frame.PositionX, frame.PositionY = 80, 80
		}
	}
	return 0, p.save(hostID, frame, now)
}

func anyOverlapWithin(rects, others []hostRect) bool {
	for _, rect := range rects {
		if anyOverlap(rect, others) {
			return true
		}
	}
	return false
}

// growSaved widens a saved host to hold its new systems when the space beside
// it is free. Hemmed in, it keeps its size and the canvas compresses what it
// holds, as it does for any frame that receives children.
func (p *reviewHostPlacement) growSaved(hostID string, saved *savedHostFrame, held, others []hostRect, shift float64, now int64) error {
	all := append([]hostRect{}, others...)
	for _, rect := range held {
		rect.y += shift
		all = append(all, rect)
	}
	box, ok := boundsOf(all)
	if !ok {
		return nil
	}
	content := saved.scale * saved.interiorScale
	grown := saved.rect
	grown.width = math.Max(grown.width, (box.x+box.width)*content+hostFrameGap*saved.scale)
	grown.height = math.Max(grown.height, (box.y+box.height)*content+hostFrameGap*saved.scale)
	if grown == saved.rect {
		return nil
	}
	var siblings []hostRect
	var err error
	if saved.parentID.Valid {
		// Growing inside another frame could spill out of it.
		return nil
	} else if siblings, err = p.roots(hostID); err != nil {
		return err
	}
	if anyOverlap(grown, siblings) {
		return nil
	}
	_, err = p.tx.Exec(`UPDATE floor_layouts SET width=?,height=?,updated_at=? WHERE workspace_id=? AND node_type='infra' AND node_id=?`,
		grown.width/saved.scale, grown.height/saved.scale, now, p.workspaceID, hostID)
	return err
}
