package db

import (
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"time"
)

var ErrInfraRecordRevision = errors.New("infrastructure record changed. Read the current revision before saving")

type InfraRecordEntry struct {
	InfraID     string          `json:"infraId"`
	Environment string          `json:"environment"`
	Field       string          `json:"field"`
	Revision    int             `json:"revision"`
	Value       json.RawMessage `json:"value"`
	State       string          `json:"state"`
	Source      string          `json:"source"`
	Author      string          `json:"author"`
	Evidence    string          `json:"evidence,omitempty"`
	UpdatedAt   int64           `json:"updatedAt"`
}

// The latest revision is retained even for cleared fields so two authors
// can tell an empty field from an edit written against an old revision.
func GetInfraRecordEntries(db Reader, workspaceID, infraID string, history bool) ([]InfraRecordEntry, error) {
	query := `SELECT e.infra_id, e.environment, e.field, e.revision, e.value, e.state, e.source, e.author, e.evidence, e.updated_at
		FROM infra_record_entries e JOIN infra_nodes n ON n.id = e.infra_id
		WHERE n.workspace_id = ?`
	args := []any{workspaceID}
	if infraID != "" {
		query += ` AND e.infra_id = ?`
		args = append(args, infraID)
	}
	if !history {
		query += ` AND e.revision = (SELECT max(r.revision) FROM infra_record_entries r
			WHERE r.infra_id = e.infra_id AND r.environment = e.environment AND r.field = e.field)`
	}
	rows, err := db.Query(query+` ORDER BY e.infra_id, e.environment, e.field, e.revision DESC`, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	entries := []InfraRecordEntry{}
	for rows.Next() {
		var entry InfraRecordEntry
		var value string
		if err := rows.Scan(&entry.InfraID, &entry.Environment, &entry.Field, &entry.Revision, &value, &entry.State,
			&entry.Source, &entry.Author, &entry.Evidence, &entry.UpdatedAt); err != nil {
			return nil, err
		}
		entry.Value = json.RawMessage(value)
		entries = append(entries, entry)
	}
	return entries, rows.Err()
}

// RecordInfraEntries appends a batch against the revisions its author read.
// BEGIN IMMEDIATE (configured on Open) makes the comparison and write atomic.
func RecordInfraEntries(db *sql.DB, entries []InfraRecordEntry) ([]InfraRecordEntry, error) {
	tx, err := db.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback()
	saved := make([]InfraRecordEntry, 0, len(entries))
	now := time.Now().UnixMilli()
	for _, entry := range entries {
		var current int
		if err := tx.QueryRow(`SELECT coalesce(max(revision), 0) FROM infra_record_entries
			WHERE infra_id = ? AND environment = ? AND field = ?`, entry.InfraID, entry.Environment, entry.Field).Scan(&current); err != nil {
			return nil, err
		}
		if current != entry.Revision {
			return nil, fmt.Errorf("%w (%s)", ErrInfraRecordRevision, entry.Field)
		}
		entry.Revision++
		entry.UpdatedAt = now
		if _, err := tx.Exec(`INSERT INTO infra_record_entries
			(infra_id, environment, field, revision, value, state, source, author, evidence, updated_at)
			VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`, entry.InfraID, entry.Environment, entry.Field, entry.Revision,
			string(entry.Value), entry.State, entry.Source, entry.Author, entry.Evidence, now); err != nil {
			return nil, err
		}
		saved = append(saved, entry)
	}
	if err := tx.Commit(); err != nil {
		return nil, err
	}
	return saved, nil
}
