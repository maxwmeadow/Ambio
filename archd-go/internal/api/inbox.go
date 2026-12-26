package api

import (
	"database/sql"
	"encoding/json"
	"errors"
	"io"
	"log"
	"net/http"
	"path/filepath"
	"strconv"
	"strings"
	"time"

	"ambio.local/archd/internal/db"
)

// maxMessageLength is the longest message a person may send an agent, counted
// as the app counts it (MESSAGE_LIMIT in src/shared/messageLimits.ts).
const maxMessageLength = 50_000

// messageLength is a string's length in JavaScript: its UTF-16 code units.
func messageLength(text string) int {
	length := 0
	for _, r := range text {
		length++
		if r > 0xFFFF {
			length++
		}
	}
	return length
}

func decodeInbox(w http.ResponseWriter, r *http.Request, v any) bool {
	// Room for the longest message in any script, with its selection.
	r.Body = http.MaxBytesReader(w, r.Body, 512<<10)
	decoder := json.NewDecoder(r.Body)
	decoder.DisallowUnknownFields()
	if err := decoder.Decode(v); err != nil {
		jsonError(w, "invalid or oversized inbox request", 400)
		return false
	}
	if decoder.Decode(&struct{}{}) != io.EOF {
		jsonError(w, "expected one JSON object", 400)
		return false
	}
	return true
}
func inboxError(w http.ResponseWriter, err error) {
	if errors.Is(err, db.ErrInboxConflict) || errors.Is(err, db.ErrSheetBinding) {
		jsonError(w, err.Error(), 409)
	} else if errors.Is(err, sql.ErrNoRows) {
		jsonError(w, "message not found", 404)
	} else {
		jsonError(w, err.Error(), 500)
	}
}
func (s *Server) publishInbox(item db.InboxItem) {
	item.LeaseToken = ""
	item.SheetContext = ""
	item.BuildSpec = ""
	s.broadcastPatch("canvas:message", item)
}
func (s *Server) handleInboxHistory(w http.ResponseWriter, r *http.Request) {
	if r.Method != "GET" {
		http.NotFound(w, r)
		return
	}
	d, err := s.dbFor(r.URL.Query().Get("workspace"))
	if err != nil {
		jsonError(w, err.Error(), 404)
		return
	}
	limit, _ := strconv.Atoi(r.URL.Query().Get("limit"))
	if limit < 1 || limit > 100 {
		limit = 50
	}
	items, err := db.InboxThreadHistory(d, r.URL.Query().Get("workspace"), r.URL.Query().Get("thread"), r.URL.Query().Get("before"), limit, time.Now().UnixMilli())
	if err != nil {
		inboxError(w, err)
		return
	}
	next := ""
	if len(items) == limit {
		next = items[len(items)-1].ID
	}
	withCodeChecks(d, r.URL.Query().Get("workspace"), items)
	available, err := db.CountQueuedCanvasMessages(d, r.URL.Query().Get("workspace"))
	if err != nil {
		inboxError(w, err)
		return
	}
	page := map[string]any{"messages": items, "nextCursor": next, "availableCount": available}
	// The newest page of a project also says which conversations it has: the
	// page alone shows only those that spoke lately.
	if r.URL.Query().Get("thread") == "" && r.URL.Query().Get("before") == "" {
		if page["conversations"], err = db.InboxConversations(d, r.URL.Query().Get("workspace"), time.Now().UnixMilli()); err != nil {
			inboxError(w, err)
			return
		}
	}
	jsonOK(w, page)
}

// handleInboxSaid returns what was said in a project's conversations since a
// point, for the search index. A project that is not open is read without
// opening it: that would start watching and indexing its files.
func (s *Server) handleInboxSaid(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.NotFound(w, r)
		return
	}
	query := r.URL.Query()
	workspace := query.Get("workspace")
	path, err := s.workspaceDataPath(workspace)
	if err != nil {
		jsonError(w, err.Error(), 404)
		return
	}
	s.mu.RLock()
	d, open := s.dbs[workspace]
	s.mu.RUnlock()
	if !open {
		var version int
		d, version, err = db.OpenMetadata(filepath.Join(path, "ambio.db"))
		if err != nil {
			jsonError(w, "this project has no saved conversations to read", 404)
			return
		}
		defer d.Close()
		if version != db.SchemaVersion {
			jsonError(w, "this project is updated when it is next opened", 409)
			return
		}
	}
	after, _ := strconv.ParseInt(query.Get("after"), 10, 64)
	limit, _ := strconv.Atoi(query.Get("limit"))
	said, err := db.SaidSince(d, workspace, after, query.Get("afterId"), limit)
	if err != nil {
		inboxError(w, err)
		return
	}
	jsonOK(w, map[string]any{"messages": said})
}

// Delivery inspects exactly one request without taking an agent's lease.
func (s *Server) handleInboxMessage(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.NotFound(w, r)
		return
	}
	workspace, id := r.URL.Query().Get("workspace"), r.URL.Query().Get("messageId")
	if workspace == "" || id == "" {
		jsonError(w, "workspace and messageId are required", 400)
		return
	}
	d, err := s.dbFor(workspace)
	if err != nil {
		inboxError(w, err)
		return
	}
	item, err := db.ReadInboxItem(d, id, time.Now().UnixMilli())
	if err != nil {
		inboxError(w, err)
		return
	}
	if item.WorkspaceID != workspace {
		inboxError(w, sql.ErrNoRows)
		return
	}
	item.LeaseToken, item.SheetContext, item.BuildSpec = "", "", ""
	w.Header().Set("Cache-Control", "no-store")
	jsonOK(w, item)
}

// withCodeChecks re-checks make-the-code-match orders against the code now.
// A failed check leaves the orders as they are.
func withCodeChecks(d *sql.DB, workspaceID string, items []db.InboxItem) {
	ids := make([]string, 0, len(items))
	for _, item := range items {
		ids = append(ids, item.ID)
	}
	checks, err := db.WorkOrderCodeChecks(d, workspaceID, ids)
	if err != nil {
		log.Printf("[archd] work order code checks: %v", err)
		return
	}
	for i := range items {
		items[i].CodeChecks = checks[items[i].ID]
	}
}

func (s *Server) handleInboxSnapshot(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.NotFound(w, r)
		return
	}
	workspace, messageID := r.URL.Query().Get("workspace"), r.URL.Query().Get("messageId")
	if workspace == "" || messageID == "" {
		jsonError(w, "workspace and messageId are required", http.StatusBadRequest)
		return
	}
	d, err := s.dbFor(workspace)
	if err != nil {
		inboxError(w, err)
		return
	}
	message, err := db.GetCanvasMessage(d, messageID)
	if err != nil {
		inboxError(w, err)
		return
	}
	if message == nil || message.WorkspaceID != workspace {
		inboxError(w, sql.ErrNoRows)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	jsonOK(w, map[string]string{"sheetContext": message.SheetContext, "buildSpec": message.BuildSpec})
}
func (s *Server) handleInboxSnapshotComparison(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.NotFound(w, r)
		return
	}
	workspace, messageID := r.URL.Query().Get("workspace"), r.URL.Query().Get("messageId")
	if workspace == "" || messageID == "" {
		jsonError(w, "workspace and messageId are required", http.StatusBadRequest)
		return
	}
	d, err := s.dbFor(workspace)
	if err != nil {
		inboxError(w, err)
		return
	}
	message, err := db.GetCanvasMessage(d, messageID)
	if err != nil {
		inboxError(w, err)
		return
	}
	if message == nil || message.WorkspaceID != workspace || message.SheetID == nil {
		inboxError(w, sql.ErrNoRows)
		return
	}
	tx, err := d.Begin()
	if err != nil {
		inboxError(w, err)
		return
	}
	defer tx.Rollback()
	comparison, err := db.CompareWorkOrderSnapshot(tx, workspace, message)
	if err != nil {
		inboxError(w, err)
		return
	}
	w.Header().Set("Cache-Control", "no-store")
	jsonOK(w, comparison)
}
func (s *Server) handleInboxClaim(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.NotFound(w, r)
		return
	}
	var body struct {
		WorkspaceID  string `json:"workspaceId"`
		ConnectionID string `json:"connectionId"`
		Agent        string `json:"agent"`
		MessageID    string `json:"messageId"`
	}
	if !decodeInbox(w, r, &body) {
		return
	}
	if len(body.ConnectionID) < 1 || len(body.ConnectionID) > 128 || len(body.Agent) < 1 || len(body.Agent) > 128 {
		jsonError(w, "connectionId and agent required (maximum 128 characters)", 400)
		return
	}
	if len(body.MessageID) > 128 {
		jsonError(w, "messageId is too long", 400)
		return
	}
	d, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), 404)
		return
	}
	var items []db.InboxItem
	if body.MessageID != "" {
		items, err = db.ClaimInboxByID(d, body.WorkspaceID, body.ConnectionID, body.Agent, body.MessageID, time.Now().UnixMilli())
	} else {
		items, err = db.ClaimInbox(d, body.WorkspaceID, body.ConnectionID, body.Agent, time.Now().UnixMilli())
	}
	if err != nil {
		inboxError(w, err)
		return
	}
	for _, item := range items {
		s.publishInbox(item)
	}
	// Large snapshots are fetched separately, only for the claimed instruction.
	for i := range items {
		items[i].SheetContext = ""
		items[i].BuildSpec = ""
		// The agent gets the conversation so far with the turn it claimed.
		turns, omitted, err := db.InboxConversation(d, body.WorkspaceID, items[i].ThreadID, items[i].ID)
		if err != nil {
			inboxError(w, err)
			return
		}
		items[i].Conversation, items[i].ConversationOmitted = turns, omitted
	}
	jsonOK(w, map[string]any{"protocolVersion": 1, "workspaceId": body.WorkspaceID, "messages": items})
}
func (s *Server) handleInboxContext(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.NotFound(w, r)
		return
	}
	var body struct {
		WorkspaceID string `json:"workspaceId"`
		MsgID       string `json:"msgId"`
		LeaseToken  string `json:"leaseToken"`
		Offset      int    `json:"offset"`
	}
	if !decodeInbox(w, r, &body) {
		return
	}
	d, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), 404)
		return
	}
	item, err := db.ReadInboxItem(d, body.MsgID, time.Now().UnixMilli())
	if err != nil {
		inboxError(w, err)
		return
	}
	if item.WorkspaceID != body.WorkspaceID || item.LeaseToken != body.LeaseToken || body.LeaseToken == "" || item.Status != "delivered" {
		inboxError(w, db.ErrInboxConflict)
		return
	}
	message, err := db.GetCanvasMessage(d, body.MsgID)
	if err != nil {
		inboxError(w, err)
		return
	}
	if message == nil {
		inboxError(w, sql.ErrNoRows)
		return
	}
	content := []rune(message.SheetContext + "\n" + message.BuildSpec)
	if body.Offset < 0 || body.Offset > len(content) {
		jsonError(w, "invalid context offset", 400)
		return
	}
	end := body.Offset + 12000
	if end > len(content) {
		end = len(content)
	}
	next := -1
	if end < len(content) {
		next = end
	}
	jsonOK(w, map[string]any{"text": string(content[body.Offset:end]), "nextOffset": next, "totalCharacters": len(content)})
}

// handleInboxRelease lets the holder of a claim give it up (db.ReleaseInbox).
func (s *Server) handleInboxRelease(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.NotFound(w, r)
		return
	}
	var body struct {
		WorkspaceID string `json:"workspaceId"`
		MsgID       string `json:"msgId"`
		LeaseToken  string `json:"leaseToken"`
	}
	if !decodeInbox(w, r, &body) {
		return
	}
	d, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), 404)
		return
	}
	if err = db.ReleaseInbox(d, body.WorkspaceID, body.MsgID, body.LeaseToken); err != nil {
		inboxError(w, err)
		return
	}
	item, err := db.ReadInboxItem(d, body.MsgID, time.Now().UnixMilli())
	if err != nil {
		inboxError(w, err)
		return
	}
	s.publishInbox(*item)
	item.LeaseToken = ""
	jsonOK(w, item)
}

func (s *Server) handleInboxCancel(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.NotFound(w, r)
		return
	}
	var body struct {
		WorkspaceID string `json:"workspaceId"`
		MsgID       string `json:"msgId"`
	}
	if !decodeInbox(w, r, &body) {
		return
	}
	d, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), 404)
		return
	}
	if err = db.CancelInbox(d, body.WorkspaceID, body.MsgID); err != nil {
		inboxError(w, err)
		return
	}
	item, err := db.ReadInboxItem(d, body.MsgID, time.Now().UnixMilli())
	if err != nil {
		inboxError(w, err)
		return
	}
	s.publishInbox(*item)
	item.LeaseToken = ""
	jsonOK(w, item)
}

func (s *Server) handleInboxReview(w http.ResponseWriter, r *http.Request) {
	if r.Method != "POST" {
		http.NotFound(w, r)
		return
	}
	var body struct {
		WorkspaceID string `json:"workspaceId"`
		MsgID       string `json:"msgId"`
		ReviewID    string `json:"reviewId"`
		Decision    string `json:"decision"`
		Note        string `json:"note"`
	}
	if !decodeInbox(w, r, &body) {
		return
	}
	body.Note = strings.TrimSpace(body.Note)
	if body.WorkspaceID == "" || body.MsgID == "" || len(body.MsgID) > 128 || body.ReviewID == "" || len(body.ReviewID) > 128 ||
		(body.Decision != "accepted" && body.Decision != "reopened") || len(body.Note) > 4000 || (body.Decision == "reopened" && body.Note == "") {
		jsonError(w, "valid workspaceId, msgId, reviewId, decision and reopen feedback required", 400)
		return
	}
	d, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), 404)
		return
	}
	item, err := db.ReviewInbox(d, body.WorkspaceID, body.MsgID, body.ReviewID, body.Decision, body.Note, time.Now().UnixMilli())
	if err != nil {
		inboxError(w, err)
		return
	}
	s.publishInbox(*item)
	item.LeaseToken = ""
	jsonOK(w, map[string]any{"message": item})
}

func validInboxText(text string, max int) bool {
	return strings.TrimSpace(text) != "" && len(text) <= max
}

func (s *Server) handleDeleteConversation(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodDelete {
		http.NotFound(w, r)
		return
	}
	var request struct {
		WorkspaceID string `json:"workspaceId"`
		ThreadID    string `json:"threadId"`
	}
	if !decodeInbox(w, r, &request) {
		return
	}
	if strings.TrimSpace(request.ThreadID) == "" {
		jsonError(w, "conversation is required", 400)
		return
	}
	d, err := s.dbFor(request.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), 404)
		return
	}
	if err := db.DeleteInboxConversation(d, request.WorkspaceID, request.ThreadID); err != nil {
		inboxError(w, err)
		return
	}
	s.broadcastPatch("canvas:conversation-deleted", map[string]string{"workspaceId": request.WorkspaceID, "threadId": request.ThreadID})
	jsonOK(w, map[string]bool{"deleted": true})
}
