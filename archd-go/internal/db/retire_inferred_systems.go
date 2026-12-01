package db

import "database/sql"

func isRetiredSystemSource(source string) bool {
	return source == "cluster" || source == "directory"
}

// retireInferredSystems clears the old classifier's guesses while preserving
// authored systems, file identities, direct code evidence and Git frames.
func retireInferredSystems(database *sql.DB) error {
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback()

	if err := retireBranchGuesses(tx); err != nil {
		return err
	}

	const inferred = "source IN ('cluster','directory')"
	const retired = inferred + " AND kind <> 'repository'"
	var hasInferred bool
	if err := tx.QueryRow(`SELECT EXISTS (SELECT 1 FROM systems WHERE ` + inferred + `)`).Scan(&hasInferred); err != nil {
		return err
	}
	if !hasInferred {
		return tx.Commit()
	}

	// Move authored children of guessed systems to their closest surviving ancestor.
	rows, err := tx.Query(`SELECT id, workspace_id, name, parent_id
		FROM systems WHERE NOT (` + retired + `)
		AND parent_id IN (SELECT id FROM systems WHERE ` + retired + `)
		ORDER BY workspace_id, name, id`)
	if err != nil {
		return err
	}
	type childSystem struct{ id, workspaceID, name, parentID string }
	var children []childSystem
	for rows.Next() {
		var child childSystem
		if err := rows.Scan(&child.id, &child.workspaceID, &child.name, &child.parentID); err != nil {
			rows.Close()
			return err
		}
		children = append(children, child)
	}
	if err := rows.Err(); err != nil {
		rows.Close()
		return err
	}
	if err := rows.Close(); err != nil {
		return err
	}
	// Guesses yield their names during relocation. The unique index is restored
	// after all retired rows are deleted, inside the same transaction.
	if _, err := tx.Exec(`DROP INDEX IF EXISTS systems_unique_name`); err != nil {
		return err
	}
	for _, child := range children {
		parentID, err := retainedAncestor(tx, child.parentID)
		if err != nil {
			return err
		}
		name, err := availableSystemName(tx, child.workspaceID, parentID, child.name, " (moved)")
		if err != nil {
			return err
		}
		if _, err := tx.Exec(`UPDATE systems SET parent_id=?, name=? WHERE id=?`, parentID, name, child.id); err != nil {
			return err
		}
	}

	// Remove geometry for the guessed placement. The deletion trigger would
	// otherwise turn it into a root placement that bypasses Unsorted.
	if _, err := tx.Exec(`
		INSERT INTO floor_layout_revisions(workspace_id,revision)
		  SELECT DISTINCT workspace_id, 1 FROM systems WHERE ` + inferred + `
		  ON CONFLICT(workspace_id) DO UPDATE SET revision=revision+1;
		DELETE FROM floor_layouts
		  WHERE node_type='file' AND containment_kind='part_of' AND parent_node_type='system'
		  AND node_id IN (SELECT id FROM files WHERE system_id IN (SELECT id FROM systems WHERE ` + inferred + `));
		UPDATE files SET system_id=NULL WHERE system_id IN (SELECT id FROM systems WHERE ` + inferred + `);
		UPDATE sheet_elements SET parent_system_id=NULL WHERE parent_system_id IN (SELECT id FROM systems WHERE ` + retired + `);
		UPDATE systems SET source='repository' WHERE kind='repository' AND ` + inferred + `;
		DELETE FROM systems WHERE ` + retired + `;
		CREATE UNIQUE INDEX systems_unique_name ON systems(workspace_id, COALESCE(parent_id, ''), name);
		WITH RECURSIVE hierarchy(id, depth) AS (
		  SELECT id, 0 FROM systems WHERE parent_id IS NULL
		  UNION ALL
		  SELECT child.id, hierarchy.depth + 1 FROM systems child JOIN hierarchy ON child.parent_id=hierarchy.id
		)
		UPDATE systems SET depth=(SELECT hierarchy.depth FROM hierarchy WHERE hierarchy.id=systems.id)
		  WHERE id IN (SELECT id FROM hierarchy);
	`); err != nil {
		return err
	}
	return tx.Commit()
}

func retainedAncestor(tx *sql.Tx, parentID string) (*string, error) {
	seen := make(map[string]bool)
	for parentID != "" && !seen[parentID] {
		seen[parentID] = true
		var next *string
		var keep bool
		err := tx.QueryRow(`SELECT parent_id, kind='repository' OR source NOT IN ('cluster','directory')
			FROM systems WHERE id=?`, parentID).Scan(&next, &keep)
		if err == sql.ErrNoRows {
			return nil, nil
		}
		if err != nil {
			return nil, err
		}
		if keep {
			return &parentID, nil
		}
		if next == nil {
			break
		}
		parentID = *next
	}
	return nil, nil
}
