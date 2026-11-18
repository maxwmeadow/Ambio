package api

import (
	"database/sql"
	"encoding/json"
	"log"
	"net/http"
	"time"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/delta"
)

// Review Changes is a history of what changed, entry by entry: each agent
// turn Ambio ran, each commit, and what is not committed yet. The app keeps
// the entries and their code; archd answers for the map half of each one.
// Nothing here is acknowledged or counted (DECISIONS 2026-11-17).

// maxHistoryWindows bounds one request; the panel asks for one page at a time.
const maxHistoryWindows = 200

// historyRoot is the checkout at path, else the one named, else the primary.
func historyRoot(sqlDB *sql.DB, workspaceID, rootID, path string) (db.Root, error) {
	if path != "" {
		if root, ok, err := resolveWorkspaceRootForCwd(sqlDB, workspaceID, path); err != nil {
			return db.Root{}, err
		} else if ok {
			return root, nil
		}
	}
	return resolveWorkspaceRoot(sqlDB, workspaceID, rootID, "")
}

// POST /api/history/mark {workspaceId, path?, rootId?}
//
// Saves the checkout's architecture as it is now and answers when, so an
// agent turn's map changes can be compared from exactly its start to its end.
// While a sync is reshaping the map nothing is saved: the turn's changes then
// come from the journal alone.
func (s *Server) handleHistoryMark(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var body struct {
		WorkspaceID string `json:"workspaceId"`
		RootID      string `json:"rootId"`
		Path        string `json:"path"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		jsonError(w, "invalid body", http.StatusBadRequest)
		return
	}
	sqlDB, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	root, err := historyRoot(sqlDB, body.WorkspaceID, body.RootID, body.Path)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	at := time.Now().UnixMilli()
	saved := false
	if !s.workspaceSyncing(sqlDB, body.WorkspaceID) {
		if _, err := s.saveDeltaSnapshotForRoot(sqlDB, root, at); err != nil {
			log.Printf("api: history mark for %s: %v", body.WorkspaceID, err)
		} else {
			saved = true
		}
	}
	jsonOK(w, map[string]any{"at": at, "rootId": root.ID, "saved": saved})
}

type historyWindow struct {
	ID      string     `json:"id"`
	Since   int64      `json:"since"`
	Until   int64      `json:"until"`
	Exclude [][2]int64 `json:"exclude"`
}

// POST /api/history/map {workspaceId, path?, rootId?, windows: [{id, since, until, exclude?}]}
//
// The map changes in each window of time: what the agent's turn, the commit
// or the uncommitted work did to the architecture. Time a window excludes
// belongs to another entry (a turn), so its changes are not told twice.
func (s *Server) handleHistoryMap(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var body struct {
		WorkspaceID string          `json:"workspaceId"`
		RootID      string          `json:"rootId"`
		Path        string          `json:"path"`
		Windows     []historyWindow `json:"windows"`
	}
	if err := json.NewDecoder(r.Body).Decode(&body); err != nil {
		jsonError(w, "invalid body", http.StatusBadRequest)
		return
	}
	if len(body.Windows) > maxHistoryWindows {
		jsonError(w, "too many windows", http.StatusBadRequest)
		return
	}
	sqlDB, err := s.dbFor(body.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	root, err := historyRoot(sqlDB, body.WorkspaceID, body.RootID, body.Path)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	result := map[string]delta.Summary{}
	if len(body.Windows) == 0 {
		jsonOK(w, map[string]any{"windows": result})
		return
	}
	earliest := body.Windows[0].Since
	for _, window := range body.Windows {
		if window.Since < earliest {
			earliest = window.Since
		}
	}
	events, err := db.GetStructuralEventsForRoot(sqlDB, body.WorkspaceID, root.ID, root.Branch, earliest)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	sessions, err := db.GetWorkSessionsForRoot(sqlDB, body.WorkspaceID, root.ID, root.Branch, earliest)
	if err != nil {
		log.Printf("api: history sessions for %s: %v", body.WorkspaceID, err)
	}
	intents := dispatchedIntents(sqlDB, body.WorkspaceID)
	snapshot := func(at int64) *delta.ArchitectureSnapshot {
		encoded, err := db.GetDeltaSnapshotForRoot(sqlDB, body.WorkspaceID, root.ID, root.Branch, at)
		if err != nil || encoded == "" {
			return nil
		}
		var decoded delta.ArchitectureSnapshot
		if json.Unmarshal([]byte(encoded), &decoded) != nil {
			return nil
		}
		return &decoded
	}
	for _, window := range body.Windows {
		if window.ID == "" || window.Until < window.Since {
			continue
		}
		summary := delta.Aggregate(windowEvents(events, window), window.Since, window.Until)
		summary.RootID = root.ID
		summary.Branch = root.Branch
		// Only a window with the map saved at both ends (a turn's) can compare
		// architectures; an excluded span would otherwise leak into it.
		var before, after *delta.ArchitectureSnapshot
		if len(window.Exclude) == 0 {
			before, after = snapshot(window.Since), snapshot(window.Until)
		}
		if before == nil || after == nil {
			before, after = nil, nil
		}
		summary.Claims = delta.BuildClaimsWithSnapshots(summary, before, after)
		summary.Claims = delta.ClassifyRealization(summary.Claims, intents)
		summary.Claims = attachCodeFit(sqlDB, body.WorkspaceID, summary.Claims)
		summary.Sessions = []db.WorkSession{}
		for _, session := range sessions {
			if session.StartedAt <= window.Until && (session.EndedAt == 0 || session.EndedAt >= window.Since) {
				summary.Sessions = append(summary.Sessions, session)
			}
		}
		result[window.ID] = summary
	}
	jsonOK(w, map[string]any{"rootId": root.ID, "branch": root.Branch, "windows": result})
}

// windowEvents keeps the journal entries inside a window and outside the
// spans it excludes.
func windowEvents(events []db.StructuralEvent, window historyWindow) []db.StructuralEvent {
	kept := make([]db.StructuralEvent, 0)
	for _, event := range events {
		if event.TS <= window.Since || event.TS > window.Until {
			continue
		}
		excluded := false
		for _, span := range window.Exclude {
			if event.TS > span[0] && event.TS <= span[1] {
				excluded = true
				break
			}
		}
		if !excluded {
			kept = append(kept, event)
		}
	}
	return kept
}
