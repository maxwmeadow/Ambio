package db

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"strings"

	"github.com/google/uuid"
)

const InboxLeaseMillis int64 = 15 * 60 * 1000

var ErrInboxConflict = errors.New("message changed, claim expired, or another agent owns it; check the inbox again")

// Replies belong to messages, never to ephemeral canvas objects.
type InboxReply struct {
	Body      string      `json:"body"`
	Agent     string      `json:"agent"`
	CreatedAt int64       `json:"createdAt"`
	Result    *WorkResult `json:"result,omitempty"`
}
type WorkCheck struct {
	Command string `json:"command"`
	Outcome string `json:"outcome"`
}

// Result fields are reported by the agent. Ambio's independent checks are
// displayed separately, rather than silently promoting these claims to proof.
type WorkResult struct {
	Commit       string      `json:"commit,omitempty"`
	ChangedFiles []string    `json:"changedFiles,omitempty"`
	Checks       []WorkCheck `json:"checks,omitempty"`
	Remaining    []string    `json:"remaining,omitempty"`
}
type InboxReview struct {
	ID        string `json:"id"`
	Decision  string `json:"decision"`
	Note      string `json:"note"`
	CreatedAt int64  `json:"createdAt"`
}
type WorkOrderChange struct {
	Kind         string `json:"kind"`
	SubjectLabel string `json:"subjectLabel"`
	ObjectLabel  string `json:"objectLabel,omitempty"`
	Count        int    `json:"count"`
	At           int64  `json:"at"`
}
type InboxItem struct {
	CanvasMessage
	SentSheetName     string            `json:"sentSheetName,omitempty"`
	SentSheetRevision int               `json:"sentSheetRevision,omitempty"`
	LeaseToken        string            `json:"leaseToken,omitempty"`
	LeaseExpiresAt    int64             `json:"leaseExpiresAt,omitempty"`
	Agent             string            `json:"agent,omitempty"`
	Reply             *InboxReply       `json:"reply,omitempty"`
	PriorReplies      []InboxReply      `json:"priorReplies,omitempty"`
	Review            *InboxReview      `json:"review,omitempty"`
	Reviews           []InboxReview     `json:"reviews,omitempty"`
	Sessions          []WorkSession     `json:"sessions,omitempty"`
	Changes           []WorkOrderChange `json:"changes,omitempty"`
	// CodeChecks are a make-the-code-match order's disagreements, re-checked
	// against the code when the order is read (code_checks.go).
	CodeChecks []CodeCheckResult `json:"codeChecks,omitempty"`
	// Conversation is what was said before this turn in the same thread. It
	// is filled only for the agent claiming the turn (InboxConversation).
	Conversation []ThreadTurn `json:"conversation,omitempty"`
	// ConversationOmitted counts earlier turns left out of Conversation.
	ConversationOmitted int `json:"conversationOmitted,omitempty"`
	// Mapping marks the turn a setup mapping run was sent as. It is not a
	// conversation: the agent panel and the session strip leave it out.
	Mapping bool `json:"mapping,omitempty"`
}

// ThreadTurn is one earlier exchange in a conversation: what the user asked
// and, when there was one, what the agent answered. Ambio keeps this so the
// agent picking up the next turn has the conversation whatever host it runs
// in and whether or not that host remembers its own session.
type ThreadTurn struct {
	MessageID string `json:"messageId"`
	Plan      bool   `json:"plan,omitempty"`
	Request   string `json:"request"`
	SheetName string `json:"sheetName,omitempty"`
	Status    string `json:"status"`
	CreatedAt int64  `json:"createdAt"`
	// Reply is the agent's answer; ReplyTruncated says it was shortened here.
	Reply          string      `json:"reply,omitempty"`
	ReplyTruncated bool        `json:"replyTruncated,omitempty"`
	Agent          string      `json:"agent,omitempty"`
	Result         *WorkResult `json:"result,omitempty"`
	// Review is the user's verdict on the answer: "accepted" or "reopened".
	Review     string `json:"review,omitempty"`
	ReviewNote string `json:"reviewNote,omitempty"`
}

const (
	// ConversationTurnLimit bounds how many earlier turns an agent is handed.
	ConversationTurnLimit = 20
	// conversationTextLimit bounds each request and reply in that history.
	conversationTextLimit = 6000
)

func clipConversationText(text string) (string, bool) {
	runes := []rune(text)
	if len(runes) <= conversationTextLimit {
		return text, false
	}
	return string(runes[:conversationTextLimit]) + "…", true
}

// InboxConversation returns the turns of a thread that came before one
// message, oldest first, and how many older ones were left out. Cancelled
// turns are skipped: nothing was asked in the end.
func InboxConversation(d *sql.DB, workspace, threadID, messageID string) ([]ThreadTurn, int, error) {
	if threadID == "" {
		return nil, 0, nil
	}
	rows, err := d.Query(`SELECT m.id,m.plan,m.note,
 CASE WHEN json_valid(m.sheet_context) THEN CAST(COALESCE(json_extract(m.sheet_context,'$.sheet.name'),'') AS TEXT) ELSE '' END,
 m.status,m.created_at,COALESCE(r.body,''),COALESCE(r.agent,''),COALESCE(r.result_json,''),
 COALESCE(v.decision,''),COALESCE(v.note,'')
 FROM canvas_outbox m LEFT JOIN canvas_replies r ON r.message_id=m.id
 LEFT JOIN canvas_review_events v ON v.id=(SELECT id FROM canvas_review_events WHERE message_id=m.id ORDER BY rowid DESC LIMIT 1)
 WHERE m.workspace_id=? AND m.thread_id=? AND m.id<>? AND m.status<>'cancelled'
 AND (m.created_at,m.id)<(SELECT created_at,id FROM canvas_outbox WHERE id=?)
 ORDER BY m.created_at DESC,m.id DESC`, workspace, threadID, messageID, messageID)
	if err != nil {
		return nil, 0, err
	}
	defer rows.Close()
	turns := []ThreadTurn{}
	omitted := 0
	for rows.Next() {
		var turn ThreadTurn
		var resultJSON string
		if err := rows.Scan(&turn.MessageID, &turn.Plan, &turn.Request, &turn.SheetName, &turn.Status, &turn.CreatedAt,
			&turn.Reply, &turn.Agent, &resultJSON, &turn.Review, &turn.ReviewNote); err != nil {
			return nil, 0, err
		}
		if len(turns) >= ConversationTurnLimit {
			omitted++
			continue
		}
		if resultJSON != "" {
			if err := json.Unmarshal([]byte(resultJSON), &turn.Result); err != nil {
				return nil, 0, err
			}
		}
		turn.Request, _ = clipConversationText(turn.Request)
		turn.Reply, turn.ReplyTruncated = clipConversationText(turn.Reply)
		turns = append(turns, turn)
	}
	if err := rows.Err(); err != nil {
		return nil, 0, err
	}
	for i, j := 0, len(turns)-1; i < j; i, j = i+1, j-1 {
		turns[i], turns[j] = turns[j], turns[i]
	}
	return turns, omitted, nil
}

func migrateInbox(d *sql.DB) error {
	_, err := d.Exec(`
 CREATE TABLE IF NOT EXISTS canvas_claims (
 message_id TEXT PRIMARY KEY REFERENCES canvas_outbox(id) ON DELETE CASCADE,
 owner TEXT NOT NULL, agent TEXT NOT NULL, token TEXT NOT NULL,
 expires_at INTEGER NOT NULL, attempts INTEGER NOT NULL DEFAULT 1 CHECK(attempts>0)
 );
 CREATE INDEX IF NOT EXISTS canvas_history_order ON canvas_outbox(workspace_id,created_at,id);
 CREATE TABLE IF NOT EXISTS canvas_replies (
 message_id TEXT PRIMARY KEY REFERENCES canvas_outbox(id) ON DELETE CASCADE,
 body TEXT NOT NULL CHECK(length(trim(body))>0), agent TEXT NOT NULL,
 token TEXT NOT NULL, created_at INTEGER NOT NULL
 );
 CREATE TABLE IF NOT EXISTS canvas_reply_history (
 id INTEGER PRIMARY KEY AUTOINCREMENT,
 message_id TEXT NOT NULL REFERENCES canvas_outbox(id) ON DELETE CASCADE,
 body TEXT NOT NULL, agent TEXT NOT NULL, result_json TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS canvas_reply_history_message ON canvas_reply_history(message_id,id);
 CREATE TABLE IF NOT EXISTS canvas_review_events (
 id TEXT PRIMARY KEY,
 message_id TEXT NOT NULL REFERENCES canvas_outbox(id) ON DELETE CASCADE,
 decision TEXT NOT NULL CHECK(decision IN ('accepted','reopened')),
 note TEXT NOT NULL DEFAULT '', created_at INTEGER NOT NULL
 );
 CREATE INDEX IF NOT EXISTS canvas_review_events_message ON canvas_review_events(message_id,created_at,id);
 INSERT OR IGNORE INTO canvas_replies(message_id,body,agent,token,created_at)
 SELECT m.id,a.body,a.author,'legacy',COALESCE(m.answered_at,a.created_at)
 FROM canvas_outbox m JOIN annotations a ON a.id=m.answer_annotation_id
 WHERE m.status='answered' AND length(trim(a.body))>0;
 UPDATE canvas_outbox SET status='queued',delivered_to=NULL,delivered_at=NULL
 WHERE status='delivered' AND NOT EXISTS(SELECT 1 FROM canvas_claims c WHERE c.message_id=canvas_outbox.id);
 CREATE TRIGGER IF NOT EXISTS canvas_status_insert BEFORE INSERT ON canvas_outbox
 WHEN NEW.status NOT IN ('queued','delivered','answered','cancelled') BEGIN SELECT RAISE(ABORT,'invalid canvas status'); END;
 CREATE TRIGGER IF NOT EXISTS canvas_status_update BEFORE UPDATE OF status ON canvas_outbox
 WHEN NEW.status NOT IN ('queued','delivered','answered','cancelled') BEGIN SELECT RAISE(ABORT,'invalid canvas status'); END;
	`)
	if err != nil {
		return err
	}
	_, err = d.Exec(`ALTER TABLE canvas_replies ADD COLUMN result_json TEXT NOT NULL DEFAULT ''`)
	if err != nil && !strings.Contains(err.Error(), "duplicate column name") {
		return err
	}
	return nil
}

const inboxColumns = `m.id,m.workspace_id,m.delivery_mode,m.thread_id,m.plan,m.target_host,m.sheet_id,m.note,m.selection,m.change_summary,
 CASE WHEN json_valid(m.sheet_context) THEN CAST(COALESCE(json_extract(m.sheet_context,'$.sheet.name'),'') AS TEXT) ELSE '' END,
 CASE WHEN json_valid(m.sheet_context) THEN CAST(COALESCE(json_extract(m.sheet_context,'$.sheet.revision'),0) AS INTEGER) ELSE 0 END,
 m.status,m.delivered_to,m.answer_annotation_id,m.created_at,m.delivered_at,m.answered_at,
 COALESCE(c.token,''),COALESCE(c.expires_at,0),COALESCE(c.agent,''),
 r.body,COALESCE(r.agent,''),COALESCE(r.created_at,0),COALESCE(r.result_json,''),
 v.id,COALESCE(v.decision,''),COALESCE(v.note,''),COALESCE(v.created_at,0)`
const inboxJoins = ` FROM canvas_outbox m LEFT JOIN canvas_claims c ON c.message_id=m.id LEFT JOIN canvas_replies r ON r.message_id=m.id
 LEFT JOIN canvas_review_events v ON v.id=(SELECT id FROM canvas_review_events WHERE message_id=m.id ORDER BY rowid DESC LIMIT 1) `

type inboxScanner interface{ Scan(...any) error }

func scanInbox(row inboxScanner, now int64) (*InboxItem, error) {
	item := &InboxItem{}
	var body sql.NullString
	var resultJSON string
	var reviewID sql.NullString
	var review InboxReview
	reply := &InboxReply{}
	err := row.Scan(&item.ID, &item.WorkspaceID, &item.DeliveryMode, &item.ThreadID, &item.Plan, &item.TargetHost, &item.SheetID, &item.Note, &item.Selection, &item.ChangeSummary,
		&item.SentSheetName, &item.SentSheetRevision,
		&item.Status, &item.DeliveredTo, &item.AnswerAnnotationID, &item.CreatedAt, &item.DeliveredAt, &item.AnsweredAt,
		&item.LeaseToken, &item.LeaseExpiresAt, &item.Agent, &body, &reply.Agent, &reply.CreatedAt, &resultJSON,
		&reviewID, &review.Decision, &review.Note, &review.CreatedAt)
	if err != nil {
		return nil, err
	}
	if body.Valid {
		reply.Body = body.String
		if resultJSON != "" {
			if err := json.Unmarshal([]byte(resultJSON), &reply.Result); err != nil {
				return nil, err
			}
		}
		item.Reply = reply
	}
	if reviewID.Valid {
		review.ID = reviewID.String
		item.Review = &review
	}
	if item.Status == "delivered" && item.LeaseExpiresAt <= now {
		item.Status = "queued"
		item.DeliveredTo = nil
	}
	return item, nil
}

// History reads replies and ownership in the same SQLite snapshot. It never
// loads large context payloads or exposes claim credentials.
// mappingMessageIDs is the turns setup mapping runs were sent as.
func mappingMessageIDs(d *sql.DB, workspace string) (map[string]bool, error) {
	rows, err := d.Query(`SELECT message_id FROM mapping_attempts WHERE workspace_id=? AND COALESCE(message_id,'')<>''`, workspace)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	ids := map[string]bool{}
	for rows.Next() {
		var id string
		if err := rows.Scan(&id); err != nil {
			return nil, err
		}
		ids[id] = true
	}
	return ids, rows.Err()
}

func InboxHistory(d *sql.DB, workspace, before string, limit int, now int64) ([]InboxItem, error) {
	return InboxThreadHistory(d, workspace, "", before, limit, now)
}

// InboxThreadHistory is InboxHistory for one conversation, or for all of them
// without a thread: opening an old conversation reads it alone rather than
// every message since.
func InboxThreadHistory(d *sql.DB, workspace, thread, before string, limit int, now int64) ([]InboxItem, error) {
	if limit < 1 || limit > 100 {
		limit = 50
	}
	rows, err := d.Query("SELECT "+inboxColumns+inboxJoins+` WHERE m.workspace_id=?
 AND (?='' OR (m.created_at,m.id)<(SELECT created_at,id FROM canvas_outbox WHERE id=? AND workspace_id=?))
 AND (?='' OR m.thread_id=? OR (m.thread_id='' AND m.id=?))
 ORDER BY m.created_at DESC,m.id DESC LIMIT ?`, workspace, before, before, workspace, thread, thread, thread, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	items := []InboxItem{}
	messageIDs := []string{}
	for rows.Next() {
		item, err := scanInbox(rows, now)
		if err != nil {
			return nil, err
		}
		item.LeaseToken = ""
		items = append(items, *item)
		messageIDs = append(messageIDs, item.ID)
	}
	if err = rows.Err(); err != nil {
		return nil, err
	}
	if err = rows.Close(); err != nil {
		return nil, err
	}
	sessions, err := InboxWorkSessions(d, workspace, messageIDs)
	if err != nil {
		return nil, err
	}
	mapping, err := mappingMessageIDs(d, workspace)
	if err != nil {
		return nil, err
	}
	for i := range items {
		items[i].Mapping = mapping[items[i].ID]
		items[i].Sessions = sessions[items[i].ID]
		if err := loadPriorReplies(d, &items[i]); err != nil {
			return nil, err
		}
		if err := loadReviews(d, &items[i]); err != nil {
			return nil, err
		}
		if err := loadWorkOrderChanges(d, &items[i]); err != nil {
			return nil, err
		}
	}
	return items, nil
}
func ReadInboxItem(d *sql.DB, id string, now int64) (*InboxItem, error) {
	item, err := scanInbox(d.QueryRow("SELECT "+inboxColumns+inboxJoins+" WHERE m.id=?", id), now)
	if err != nil {
		return nil, err
	}
	if err := loadPriorReplies(d, item); err != nil {
		return nil, err
	}
	if err := loadReviews(d, item); err != nil {
		return nil, err
	}
	return item, loadWorkOrderChanges(d, item)
}

func loadReviews(d *sql.DB, item *InboxItem) error {
	rows, err := d.Query(`SELECT id,decision,note,created_at FROM canvas_review_events WHERE message_id=? ORDER BY rowid`, item.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var review InboxReview
		if err := rows.Scan(&review.ID, &review.Decision, &review.Note, &review.CreatedAt); err != nil {
			return err
		}
		item.Reviews = append(item.Reviews, review)
	}
	return rows.Err()
}

func loadWorkOrderChanges(d *sql.DB, item *InboxItem) error {
	rows, err := d.Query(`SELECT se.kind,se.subject_label,se.object_label,se.count,se.ts
 FROM structural_events se JOIN work_sessions ws ON ws.id=se.session_id AND ws.workspace_id=se.workspace_id
 WHERE se.workspace_id=? AND ws.message_id=? ORDER BY se.ts DESC,se.id DESC LIMIT 50`, item.WorkspaceID, item.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var change WorkOrderChange
		if err := rows.Scan(&change.Kind, &change.SubjectLabel, &change.ObjectLabel, &change.Count, &change.At); err != nil {
			return err
		}
		item.Changes = append(item.Changes, change)
	}
	return rows.Err()
}

func loadPriorReplies(d *sql.DB, item *InboxItem) error {
	rows, err := d.Query(`SELECT body,agent,result_json,created_at FROM canvas_reply_history WHERE message_id=? ORDER BY id`, item.ID)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var reply InboxReply
		var resultJSON string
		if err := rows.Scan(&reply.Body, &reply.Agent, &resultJSON, &reply.CreatedAt); err != nil {
			return err
		}
		if resultJSON != "" {
			if err := json.Unmarshal([]byte(resultJSON), &reply.Result); err != nil {
				return err
			}
		}
		item.PriorReplies = append(item.PriorReplies, reply)
	}
	return rows.Err()
}

// SQLite's BEGIN IMMEDIATE serializes selection and ownership assignment.
// At most one instruction is claimed per call: don't reserve a whole backlog.
func ClaimInbox(d *sql.DB, workspace, owner, agent string, now int64) ([]InboxItem, error) {
	return claimInbox(d, workspace, owner, agent, "", now)
}

// ClaimInboxByID lets the human hand one durable request to a chosen chat.
// The ID selects work; the existing lease still fences concurrent agents.
func ClaimInboxByID(d *sql.DB, workspace, owner, agent, messageID string, now int64) ([]InboxItem, error) {
	if messageID == "" {
		return nil, ErrInboxConflict
	}
	return claimInbox(d, workspace, owner, agent, messageID, now)
}

func claimInbox(d *sql.DB, workspace, owner, agent, messageID string, now int64) ([]InboxItem, error) {
	if owner == "" || agent == "" {
		return nil, fmt.Errorf("owner and agent required")
	}
	tx, err := d.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var id string
	if messageID == "" {
		err = tx.QueryRow(`SELECT m.id FROM canvas_outbox m LEFT JOIN canvas_claims c ON c.message_id=m.id
 WHERE m.workspace_id=? AND m.delivery_mode='open' AND m.status IN ('queued','delivered')
 AND (m.target_host='' OR m.target_host=?)
 AND (c.message_id IS NULL OR c.expires_at<=? OR c.owner=?)
 ORDER BY CASE WHEN c.owner=? AND c.expires_at>? THEN 0 ELSE 1 END,m.created_at,m.id LIMIT 1`, workspace, agent, now, owner, owner, now).Scan(&id)
	} else {
		err = tx.QueryRow(`SELECT m.id FROM canvas_outbox m LEFT JOIN canvas_claims c ON c.message_id=m.id
 WHERE m.workspace_id=? AND m.id=? AND m.status IN ('queued','delivered')
 AND (c.message_id IS NULL OR c.expires_at<=? OR c.owner=?)`, workspace, messageID, now, owner).Scan(&id)
	}
	if err == sql.ErrNoRows {
		if messageID != "" {
			return nil, ErrInboxConflict
		}
		return []InboxItem{}, nil
	}
	if err != nil {
		return nil, err
	}
	token := uuid.NewString()
	var priorOwner, priorToken string
	var expiry int64
	err = tx.QueryRow(`SELECT owner,token,expires_at FROM canvas_claims WHERE message_id=?`, id).Scan(&priorOwner, &priorToken, &expiry)
	if err != nil && err != sql.ErrNoRows {
		return nil, err
	}
	if priorOwner == owner && expiry > now {
		token = priorToken
	}
	_, err = tx.Exec(`INSERT INTO canvas_claims(message_id,owner,agent,token,expires_at) VALUES(?,?,?,?,?)
 ON CONFLICT(message_id) DO UPDATE SET owner=excluded.owner,agent=excluded.agent,token=excluded.token,
 expires_at=excluded.expires_at,attempts=canvas_claims.attempts+CASE WHEN canvas_claims.token=excluded.token THEN 0 ELSE 1 END`, id, owner, agent, token, now+InboxLeaseMillis)
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(`UPDATE canvas_outbox SET status='delivered',delivered_to=?,delivered_at=? WHERE id=?`, owner, now, id)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	item, err := ReadInboxItem(d, id, now)
	if err != nil {
		return nil, err
	}
	return []InboxItem{*item}, nil
}

func ReplyInbox(d *sql.DB, workspace, id, token, body string, now int64, reported ...*WorkResult) (*InboxItem, error) {
	var result *WorkResult
	if len(reported) > 0 {
		result = reported[0]
	}
	resultJSON := ""
	if result != nil {
		encoded, err := json.Marshal(result)
		if err != nil {
			return nil, err
		}
		resultJSON = string(encoded)
	}
	tx, err := d.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var status string
	if err = tx.QueryRow(`SELECT status FROM canvas_outbox WHERE id=? AND workspace_id=?`, id, workspace).Scan(&status); err != nil {
		return nil, err
	}
	var priorBody, priorToken, priorResult string
	err = tx.QueryRow(`SELECT body,token,result_json FROM canvas_replies WHERE message_id=?`, id).Scan(&priorBody, &priorToken, &priorResult)
	if err == nil {
		if priorToken != token || priorBody != body || priorResult != resultJSON {
			return nil, ErrInboxConflict
		}
		tx.Rollback()
		return ReadInboxItem(d, id, now)
	}
	if err != sql.ErrNoRows {
		return nil, err
	}
	var agent string
	err = tx.QueryRow(`SELECT agent FROM canvas_claims WHERE message_id=? AND token=? AND expires_at>?`, id, token, now).Scan(&agent)
	if err == sql.ErrNoRows || status != "delivered" {
		return nil, ErrInboxConflict
	}
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(`INSERT INTO canvas_replies(message_id,body,agent,token,created_at,result_json) VALUES(?,?,?,?,?,?)`, id, body, agent, token, now, resultJSON)
	if err != nil {
		return nil, err
	}
	_, err = tx.Exec(`UPDATE canvas_outbox SET status='answered',answered_at=? WHERE id=?`, now, id)
	if err != nil {
		return nil, err
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return ReadInboxItem(d, id, now)
}

// ReviewInbox records the user's decision. Reopening preserves the previous
// submission and feedback, then releases the order for another explicit claim.
// The review ID makes an uncertain HTTP retry safe.
func ReviewInbox(d *sql.DB, workspace, id, reviewID, decision, note string, now int64) (*InboxItem, error) {
	tx, err := d.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	var previousMessage, previousDecision, previousNote string
	err = tx.QueryRow(`SELECT message_id,decision,note FROM canvas_review_events WHERE id=?`, reviewID).Scan(&previousMessage, &previousDecision, &previousNote)
	if err == nil {
		if previousMessage != id || previousDecision != decision || previousNote != note {
			return nil, ErrInboxConflict
		}
		tx.Rollback()
		item, err := ReadInboxItem(d, id, now)
		if err != nil || item.WorkspaceID != workspace {
			return nil, ErrInboxConflict
		}
		return item, nil
	}
	if err != sql.ErrNoRows {
		return nil, err
	}
	var status string
	if err = tx.QueryRow(`SELECT status FROM canvas_outbox WHERE id=? AND workspace_id=?`, id, workspace).Scan(&status); err != nil {
		return nil, err
	}
	if status != "answered" {
		return nil, ErrInboxConflict
	}
	var body, agent, resultJSON string
	var repliedAt int64
	if err = tx.QueryRow(`SELECT body,agent,result_json,created_at FROM canvas_replies WHERE message_id=?`, id).Scan(&body, &agent, &resultJSON, &repliedAt); err != nil {
		return nil, err
	}
	if _, err = tx.Exec(`INSERT INTO canvas_review_events(id,message_id,decision,note,created_at) VALUES(?,?,?,?,?)`, reviewID, id, decision, note, now); err != nil {
		return nil, err
	}
	if decision == "reopened" {
		if _, err = tx.Exec(`INSERT INTO canvas_reply_history(message_id,body,agent,result_json,created_at) VALUES(?,?,?,?,?)`, id, body, agent, resultJSON, repliedAt); err != nil {
			return nil, err
		}
		if _, err = tx.Exec(`DELETE FROM canvas_replies WHERE message_id=?`, id); err != nil {
			return nil, err
		}
		if _, err = tx.Exec(`DELETE FROM canvas_claims WHERE message_id=?`, id); err != nil {
			return nil, err
		}
		if _, err = tx.Exec(`UPDATE canvas_outbox SET status='queued',delivered_to=NULL,delivered_at=NULL,answered_at=NULL WHERE id=?`, id); err != nil {
			return nil, err
		}
		if _, err = tx.Exec(`UPDATE work_sessions SET ended_at=? WHERE workspace_id=? AND message_id=? AND ended_at=0`, now, workspace, id); err != nil {
			return nil, err
		}
	}
	if err = tx.Commit(); err != nil {
		return nil, err
	}
	return ReadInboxItem(d, id, now)
}

// ReleaseInbox gives up a claim its holder can no longer answer: a turn Ambio
// ran for an agent that stopped or failed without an answer. The request stays
// open, so the person can send it again at once instead of waiting for the
// lease to expire. Only the claim's own token releases it.
func ReleaseInbox(d *sql.DB, workspace, id, token string) error {
	if token == "" {
		return ErrInboxConflict
	}
	result, err := d.Exec(`DELETE FROM canvas_claims WHERE message_id=? AND token=?
 AND EXISTS (SELECT 1 FROM canvas_outbox m WHERE m.id=? AND m.workspace_id=? AND m.status IN ('queued','delivered'))`, id, token, id, workspace)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrInboxConflict
	}
	return nil
}

func CancelInbox(d *sql.DB, workspace, id string) error {
	result, err := d.Exec(`UPDATE canvas_outbox SET status='cancelled' WHERE id=? AND workspace_id=? AND status IN ('queued','delivered','cancelled')`, id, workspace)
	if err != nil {
		return err
	}
	n, err := result.RowsAffected()
	if err != nil {
		return err
	}
	if n == 0 {
		return ErrInboxConflict
	}
	return nil
}

// DeleteInboxConversation removes the transcript, preserving sheets, code and
// the structural journal. Work-session attribution outlives its chat.
func DeleteInboxConversation(d *sql.DB, workspace, thread string) error {
	if strings.TrimSpace(thread) == "" {
		return errors.New("conversation is required")
	}
	tx, err := d.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()
	var active int
	if err := tx.QueryRow(`SELECT count(*) FROM canvas_outbox WHERE workspace_id=? AND (thread_id=? OR (thread_id='' AND id=?)) AND status IN ('queued','delivered')`, workspace, thread, thread).Scan(&active); err != nil {
		return err
	}
	if active > 0 {
		return ErrInboxConflict
	}
	// Replies, claims and review events cascade; old answer annotations are
	// transcript content, not independently authored sheet notes.
	if _, err := tx.Exec(`DELETE FROM annotations WHERE id IN (SELECT answer_annotation_id FROM canvas_outbox WHERE workspace_id=? AND (thread_id=? OR (thread_id='' AND id=?)))`, workspace, thread, thread); err != nil {
		return err
	}
	if _, err := tx.Exec(`DELETE FROM canvas_outbox WHERE workspace_id=? AND (thread_id=? OR (thread_id='' AND id=?))`, workspace, thread, thread); err != nil {
		return err
	}
	return tx.Commit()
}

// SaidMessage is the words of one request and its answers, for conversation
// search: none of what InboxHistory adds for showing it.
type SaidMessage struct {
	ID        string      `json:"id"`
	ThreadID  string      `json:"threadId,omitempty"`
	Note      string      `json:"note"`
	Mapping   bool        `json:"mapping,omitempty"`
	CreatedAt int64       `json:"createdAt"`
	Agent     string      `json:"agent,omitempty"`
	Replies   []SaidReply `json:"replies,omitempty"`
	// ChangedAt is when it was last sent or answered, which the next read continues from.
	ChangedAt int64 `json:"changedAt"`
}
type SaidReply struct {
	Body      string `json:"body"`
	CreatedAt int64  `json:"createdAt"`
}

// SaidSince returns a workspace's messages sent or answered after a point,
// oldest change first, so a reader that keeps its place also hears an answer
// to a request from long ago. The place is the last message's ChangedAt and ID.
func SaidSince(d *sql.DB, workspace string, after int64, afterID string, limit int) ([]SaidMessage, error) {
	if limit < 1 || limit > 500 {
		limit = 200
	}
	rows, err := d.Query(`SELECT id,thread_id,note,created_at,agent,body,replied_at,changed FROM (
 SELECT m.id,m.thread_id,m.note,m.created_at,COALESCE(r.agent,'') AS agent,COALESCE(r.body,'') AS body,COALESCE(r.created_at,0) AS replied_at,
  MAX(m.created_at,COALESCE(r.created_at,0)) AS changed
 FROM canvas_outbox m LEFT JOIN canvas_replies r ON r.message_id=m.id WHERE m.workspace_id=?)
 WHERE (changed,id)>(?,?) ORDER BY changed,id LIMIT ?`, workspace, after, afterID, limit)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	said := []SaidMessage{}
	for rows.Next() {
		var item SaidMessage
		var reply SaidReply
		if err := rows.Scan(&item.ID, &item.ThreadID, &item.Note, &item.CreatedAt, &item.Agent, &reply.Body, &reply.CreatedAt, &item.ChangedAt); err != nil {
			return nil, err
		}
		if reply.Body != "" {
			item.Replies = []SaidReply{reply}
		}
		said = append(said, item)
	}
	if err := rows.Err(); err != nil {
		return nil, err
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	mapping, err := mappingMessageIDs(d, workspace)
	if err != nil {
		return nil, err
	}
	for i := range said {
		said[i].Mapping = mapping[said[i].ID]
		// A reopened request keeps its earlier answers.
		prior, err := d.Query(`SELECT body,created_at FROM canvas_reply_history WHERE message_id=? ORDER BY id`, said[i].ID)
		if err != nil {
			return nil, err
		}
		for prior.Next() {
			var reply SaidReply
			if err := prior.Scan(&reply.Body, &reply.CreatedAt); err != nil {
				prior.Close()
				return nil, err
			}
			said[i].Replies = append(said[i].Replies, reply)
		}
		if err := prior.Err(); err != nil {
			return nil, err
		}
		prior.Close()
	}
	return said, nil
}
