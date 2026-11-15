package db

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"strings"
	"time"
)

// LabelMappingDraftHost saves the subtitle a mapping agent gives a host it
// placed systems on ("Calculation service" for the Kubernetes deployment of
// handoff2/calculation-service). It travels with the draft and reaches the
// host when the draft is submitted, so the review shows it.
func LabelMappingDraftHost(database *sql.DB, workspaceID, id, hostID, subtitle string) (map[string]string, error) {
	subtitle = strings.TrimSpace(subtitle)
	if len([]rune(subtitle)) > 60 {
		return nil, fmt.Errorf("keep the subtitle short: a few words naming what the host runs")
	}
	tx, err := database.Begin()
	if err != nil {
		return nil, err
	}
	defer tx.Rollback() //nolint:errcheck
	if err := mappingActiveTx(tx, workspaceID, id); err != nil {
		return nil, err
	}
	hosts := []ArchitectureProposalSystem{{Name: "host label", ParentRefType: "scope", HostRefID: hostID}}
	if err := resolveProposalHosts(tx, workspaceID, hosts); err != nil {
		return nil, err
	}
	labels, err := draftHostLabelsTx(tx, id, workspaceID)
	if err != nil {
		return nil, err
	}
	if subtitle == "" {
		delete(labels, hosts[0].HostRefID)
	} else {
		labels[hosts[0].HostRefID] = subtitle
	}
	encoded, _ := json.Marshal(labels)
	result, err := tx.Exec(`UPDATE architecture_proposal_drafts SET host_labels=?,updated_at=? WHERE id=? AND workspace_id=? AND status='open'`, string(encoded), time.Now().UnixMilli(), id, workspaceID)
	if err != nil {
		return nil, err
	}
	if changed, err := result.RowsAffected(); err != nil {
		return nil, err
	} else if changed != 1 {
		return nil, fmt.Errorf("mapping draft is not open")
	}
	return labels, tx.Commit()
}

func draftHostLabelsTx(tx *sql.Tx, id, workspaceID string) (map[string]string, error) {
	var raw string
	if err := tx.QueryRow(`SELECT host_labels FROM architecture_proposal_drafts WHERE id=? AND workspace_id=?`, id, workspaceID).Scan(&raw); err != nil {
		return nil, err
	}
	labels := map[string]string{}
	if raw != "" {
		if err := json.Unmarshal([]byte(raw), &labels); err != nil {
			return nil, err
		}
	}
	return labels, nil
}

// applyDraftHostLabelsTx gives each labelled host its subtitle at submission.
// Only a host still awaiting review takes it: one someone already confirmed or
// dismissed keeps the subtitle it has.
func applyDraftHostLabelsTx(tx *sql.Tx, id, workspaceID string) error {
	labels, err := draftHostLabelsTx(tx, id, workspaceID)
	if err != nil {
		return err
	}
	for hostID, subtitle := range labels {
		if _, err := tx.Exec(`UPDATE infra_nodes SET subtitle=? WHERE id=? AND workspace_id=? AND category='platform' AND status='proposed'`, subtitle, hostID, workspaceID); err != nil {
			return err
		}
	}
	return nil
}
