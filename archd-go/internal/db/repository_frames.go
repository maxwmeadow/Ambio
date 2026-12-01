package db

import (
	"database/sql"
	"fmt"
	"time"
)

// SyncRepositoryFrames reconciles observed Git boundaries. A file or system an
// author put in a frame retains its home if the Git folder disappears.
func SyncRepositoryFrames(db *sql.DB, workspaceID string, frames []System) (bool, error) {
	tx, err := db.Begin()
	if err != nil {
		return false, err
	}
	defer tx.Rollback()

	systems, err := GetSystems(tx, workspaceID)
	if err != nil {
		return false, err
	}
	existing := make(map[string]System, len(systems))
	for _, system := range systems {
		existing[system.ID] = system
	}

	now := time.Now().UnixMilli()
	changed := false
	seen := make(map[string]bool, len(frames))
	for _, frame := range frames {
		if seen[frame.ID] {
			continue
		}
		seen[frame.ID] = true
		if _, found := existing[frame.ID]; found {
			delete(existing, frame.ID)
			continue
		}
		name, err := availableSystemName(tx, workspaceID, nil, frame.Name, " (repository)")
		if err != nil {
			return false, err
		}
		if _, err := tx.Exec(`INSERT INTO systems
			(id, workspace_id, name, source, description, created_at, updated_at, kind)
			VALUES (?, ?, ?, 'repository', ?, ?, ?, 'repository')`,
			frame.ID, workspaceID, name, frame.Description, now, now); err != nil {
			return false, err
		}
		changed = true
	}

	for _, frame := range existing {
		if frame.Kind != "repository" || frame.Source != "repository" {
			continue
		}
		result, err := tx.Exec(`DELETE FROM systems WHERE id=?
			AND NOT EXISTS (SELECT 1 FROM systems WHERE parent_id=?)
			AND NOT EXISTS (SELECT 1 FROM files WHERE system_id=?)`, frame.ID, frame.ID, frame.ID)
		if err != nil {
			return false, err
		}
		deleted, err := result.RowsAffected()
		if err != nil {
			return false, err
		}
		changed = changed || deleted > 0
	}

	if changed {
		if err := bumpFloorLayoutRevisionTx(tx, workspaceID); err != nil {
			return false, err
		}
	}
	return changed, tx.Commit()
}

func availableSystemName(tx *sql.Tx, workspaceID string, parentID *string, name, suffix string) (string, error) {
	for i, candidate := 0, name; ; i++ {
		var taken bool
		err := tx.QueryRow(`SELECT EXISTS (SELECT 1 FROM systems
			WHERE workspace_id=? AND COALESCE(parent_id,'')=COALESCE(?,'') AND name=?)`,
			workspaceID, parentID, candidate).Scan(&taken)
		if err != nil {
			return "", err
		}
		if !taken {
			return candidate, nil
		}
		if i == 0 {
			candidate = name + suffix
		} else {
			candidate = fmt.Sprintf("%s%s %d", name, suffix, i+1)
		}
	}
}
