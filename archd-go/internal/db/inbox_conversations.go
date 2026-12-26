package db

import "database/sql"

// InboxConversationSummary is one conversation of a project as the Sessions
// list needs it, whatever part of its messages a window has read.
type InboxConversationSummary struct {
	ID string `json:"id"`
	// Note is its first request, which names it until it has a title.
	Note string `json:"note"`
	// Turns counts its requests, so a reader knows whether it has them all.
	Turns     int   `json:"turns"`
	StartedAt int64 `json:"startedAt"`
	LastAt    int64 `json:"lastAt"`
	// LastID is its latest request.
	LastID    string `json:"lastId"`
	RepliedAt int64  `json:"repliedAt,omitempty"`
	// Status is where its latest request that was not cancelled stands.
	Status         string `json:"status"`
	LeaseExpiresAt int64  `json:"leaseExpiresAt,omitempty"`
	// Agent is who last answered, took or was sent a request in it.
	Agent string `json:"agent,omitempty"`
}

// InboxConversations lists every conversation of a project, the latest first.
// Setup mapping turns are not conversations and are left out.
func InboxConversations(d *sql.DB, workspace string, now int64) ([]InboxConversationSummary, error) {
	rows, err := d.Query(`SELECT m.id,CASE WHEN m.thread_id='' THEN m.id ELSE m.thread_id END,m.created_at,m.status,
 COALESCE(c.expires_at,0),COALESCE(NULLIF(r.agent,''),NULLIF(c.agent,''),m.target_host),COALESCE(r.created_at,0)
 FROM canvas_outbox m LEFT JOIN canvas_claims c ON c.message_id=m.id LEFT JOIN canvas_replies r ON r.message_id=m.id
 WHERE m.workspace_id=? AND NOT EXISTS(SELECT 1 FROM mapping_attempts a WHERE a.workspace_id=m.workspace_id AND a.message_id=m.id)
 ORDER BY m.created_at DESC,m.id DESC`, workspace)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	list := []InboxConversationSummary{}
	at := map[string]int{}
	first := map[string]string{}
	for rows.Next() {
		var id, thread, status, agent string
		var created, lease, replied int64
		if err := rows.Scan(&id, &thread, &created, &status, &lease, &agent, &replied); err != nil {
			return nil, err
		}
		if status == "delivered" && lease <= now {
			status, lease = "queued", 0
		}
		index, seen := at[thread]
		if !seen {
			index = len(list)
			at[thread] = index
			list = append(list, InboxConversationSummary{ID: thread, LastAt: created, LastID: id, Status: "cancelled"})
		}
		item := &list[index]
		item.Turns++
		item.StartedAt = created
		first[thread] = id
		item.RepliedAt = max(item.RepliedAt, replied)
		if item.Status == "cancelled" {
			item.Status, item.LeaseExpiresAt = status, lease
		}
		if item.Agent == "" {
			item.Agent = agent
		}
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	note, err := d.Prepare(`SELECT note FROM canvas_outbox WHERE id=?`)
	if err != nil {
		return nil, err
	}
	defer note.Close()
	kept := list[:0]
	for _, item := range list {
		switch err := note.QueryRow(first[item.ID]).Scan(&item.Note); err {
		case nil:
			kept = append(kept, item)
		case sql.ErrNoRows: // deleted since the list was read
		default:
			return nil, err
		}
	}
	return kept, nil
}
