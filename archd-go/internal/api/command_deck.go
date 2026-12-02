package api

import (
	"database/sql"
	"net/http"
	"os"
	"path/filepath"

	"ambio.local/archd/internal/db"
)

type commandDeckStatus struct {
	WorkspaceID      string                    `json:"workspaceId"`
	Indexed          bool                      `json:"indexed"`
	Files            int                       `json:"files"`
	Systems          int                       `json:"systems"`
	ActiveWork       []db.WorkSession          `json:"activeWork"`
	OpenPlans        int                       `json:"openPlans"`
	PendingProposals int                       `json:"pendingProposals"`
	LastActivityAt   int64                     `json:"lastActivityAt"`
	Branches         []commandDeckBranchStatus `json:"branches"`
}

type commandDeckBranchStatus struct {
	RootID         string           `json:"rootId"`
	Branch         string           `json:"branch"`
	HeadCommit     string           `json:"headCommit"`
	IsPrimary      bool             `json:"isPrimary"`
	Files          int              `json:"files"`
	Systems        int              `json:"systems"`
	ActiveWork     []db.WorkSession `json:"activeWork"`
	LastActivityAt int64            `json:"lastActivityAt"`
}

// GET /api/command-deck?workspace=...
//
// The launcher is a daily dashboard, so it needs a small read model without
// registering/watching every recent project. Opening the existing per-project
// DB is safe and keeps this summary derived from the same durable truth as the
// Floor and Mission Control. It counts nothing as waiting for review: Review
// Changes is a history, not a queue (DECISIONS 2026-11-17).
func (s *Server) handleCommandDeck(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodGet {
		http.NotFound(w, r)
		return
	}
	workspaceID := r.URL.Query().Get("workspace")
	projectDir, err := s.workspaceDataPath(workspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	dbPath := filepath.Join(projectDir, "ambio.db")
	if _, err := os.Stat(dbPath); os.IsNotExist(err) {
		jsonOK(w, commandDeckStatus{
			WorkspaceID: workspaceID,
			ActiveWork:  []db.WorkSession{},
			Branches:    []commandDeckBranchStatus{},
		})
		return
	}
	sqlDB, release, err := s.workspaceMetadata(workspaceID, dbPath)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	defer release()

	status := commandDeckStatus{
		WorkspaceID: workspaceID,
		Indexed:     true,
		ActiveWork:  []db.WorkSession{},
		Branches:    []commandDeckBranchStatus{},
	}
	_ = sqlDB.QueryRow(`SELECT COUNT(*) FROM files f JOIN roots r ON r.id=f.root_id WHERE r.workspace_id=?`,
		workspaceID).Scan(&status.Files)
	_ = sqlDB.QueryRow(`SELECT COUNT(*) FROM systems WHERE workspace_id=?`, workspaceID).Scan(&status.Systems)

	if sessions, err := db.GetActiveWorkSessions(sqlDB, workspaceID); err == nil {
		status.ActiveWork = sessions
	}
	if roots, rootsErr := db.GetActiveRoots(sqlDB, workspaceID); rootsErr == nil && len(roots) > 0 {
		for _, root := range roots {
			branch := s.commandDeckBranch(sqlDB, root)
			status.Branches = append(status.Branches, branch)
			if branch.LastActivityAt > status.LastActivityAt {
				status.LastActivityAt = branch.LastActivityAt
			}
		}
	} else {
		_ = sqlDB.QueryRow(`
			SELECT COALESCE(MAX(ts), 0) FROM structural_events WHERE workspace_id=?`,
			workspaceID,
		).Scan(&status.LastActivityAt)
	}
	_ = sqlDB.QueryRow(`
		SELECT COUNT(*) FROM planned_nodes
		WHERE workspace_id=? AND approval_status='approved'
			AND status NOT IN ('realized','flattened')`,
		workspaceID,
	).Scan(&status.OpenPlans)
	_ = sqlDB.QueryRow(`
		SELECT COUNT(*) FROM planned_nodes
		WHERE workspace_id=? AND approval_status='pending'`,
		workspaceID,
	).Scan(&status.PendingProposals)
	for _, session := range status.ActiveWork {
		if session.StartedAt > status.LastActivityAt {
			status.LastActivityAt = session.StartedAt
		}
	}
	jsonOK(w, status)
}

func (s *Server) commandDeckBranch(
	sqlDB *sql.DB,
	root db.Root,
) commandDeckBranchStatus {
	status := commandDeckBranchStatus{
		RootID: root.ID, Branch: root.Branch, HeadCommit: root.HeadCommit,
		IsPrimary: root.IsPrimary, ActiveWork: []db.WorkSession{},
	}
	_ = sqlDB.QueryRow(`SELECT COUNT(*), COUNT(DISTINCT NULLIF(system_id, '')) FROM files WHERE root_id=?`,
		root.ID).Scan(&status.Files, &status.Systems)
	if sessions, err := db.GetActiveWorkSessionsForRoot(
		sqlDB, root.WorkspaceID, root.ID, root.Branch,
	); err == nil {
		status.ActiveWork = sessions
	}
	status.LastActivityAt, _ = db.LastStructuralEventAtForRoot(
		sqlDB, root.WorkspaceID, root.ID, root.Branch,
	)
	for _, session := range status.ActiveWork {
		if session.StartedAt > status.LastActivityAt {
			status.LastActivityAt = session.StartedAt
		}
	}
	return status
}
