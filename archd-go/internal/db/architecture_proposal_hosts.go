package db

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"sort"
	"strings"

	"github.com/google/uuid"
)

// MappingHostingEvidence marks the DEPLOYS_TO relationship Finish Review
// records for a system the mapping placed on a host. The Floor places the
// system inside that host; once it sits there the canvas owns the fact
// (HostingEvidence), so moving it out later withdraws it.
const MappingHostingEvidence = "mapping:review"

// resolveProposalHosts checks each proposed system's host against the
// project's hosting infrastructure (platform nodes such as Railway or Docker)
// and stores its id. An agent may name the host instead of giving its id. A
// nested system runs wherever its parent does, so only top-level systems keep
// a host.
// A host is a platform that runs code. A gateway shares the role and routes
// requests to one; nothing can be placed on it.
func resolveProposalHosts(tx *sql.Tx, workspaceID string, systems []ArchitectureProposalSystem) error {
	var hosts []struct{ id, name string }
	loaded := false
	for i := range systems {
		system := &systems[i]
		ref := strings.TrimSpace(system.HostRefID)
		if ref == "" || system.ParentRefType != "scope" {
			system.HostRefID = ""
			continue
		}
		if !loaded {
			rows, err := tx.Query(`SELECT id,name FROM infra_nodes WHERE workspace_id=? AND category='platform' AND subtype!='gateway' AND status!='dismissed' ORDER BY name`, workspaceID)
			if err != nil {
				return err
			}
			for rows.Next() {
				var host struct{ id, name string }
				if err := rows.Scan(&host.id, &host.name); err != nil {
					rows.Close()
					return err
				}
				hosts = append(hosts, host)
			}
			if err := rows.Close(); err != nil {
				return err
			}
			loaded = true
		}
		found := ""
		for _, host := range hosts {
			if host.id == ref {
				found = host.id
				break
			}
		}
		if found == "" {
			for _, host := range hosts {
				if strings.EqualFold(host.name, ref) {
					if found != "" {
						return fmt.Errorf("system %s: more than one host is named %q; give its id", system.Name, ref)
					}
					found = host.id
				}
			}
		}
		if found == "" {
			names := make([]string, 0, len(hosts))
			for _, host := range hosts {
				names = append(names, fmt.Sprintf("%s (%s)", host.name, host.id))
			}
			sort.Strings(names)
			if len(names) == 0 {
				return fmt.Errorf("system %s: host %q is not a hosting node, and this project has none; leave host empty", system.Name, ref)
			}
			return fmt.Errorf("system %s: host %q is not a hosting node; the project's hosts are %s", system.Name, ref, strings.Join(names, ", "))
		}
		system.HostRefID = found
	}
	return nil
}

// recordProposalHostsTx runs at Finish Review. Each approved top-level system
// the mapping placed on a host deploys to it: the host is confirmed (the
// reviewer saw it hold the system) and the relationship recorded, so the
// Floor places the system inside the host frame. A host dismissed since the
// mapping began is left alone.
func recordProposalHostsTx(tx *sql.Tx, workspaceID string, systems []ArchitectureProposalSystem) error {
	evidence := MappingHostingEvidence
	for _, system := range systems {
		if system.HostRefID == "" || system.ParentRefType != "scope" || system.Decision != ProposalDecisionApproved || system.MaterializedSystemID == nil {
			continue
		}
		var status string
		err := tx.QueryRow(`SELECT status FROM infra_nodes WHERE id=? AND workspace_id=? AND category='platform' AND subtype!='gateway'`, system.HostRefID, workspaceID).Scan(&status)
		if err == sql.ErrNoRows || status == "dismissed" {
			continue
		}
		if err != nil {
			return err
		}
		if err := confirmHostChainTx(tx, workspaceID, system.HostRefID); err != nil {
			return err
		}
		if _, err := tx.Exec(`
			INSERT INTO dependencies (id, workspace_id, src, dst, src_type, dst_type, dependency_type, weight, created_by, evidence, target_item, status)
			VALUES (?,?,?,?,'system','infra','DEPLOYS_TO',1,'agent',?,'','confirmed')
			ON CONFLICT(src, dst, dependency_type, target_item) DO NOTHING`,
			uuid.NewString(), workspaceID, *system.MaterializedSystemID, system.HostRefID, evidence); err != nil {
			return err
		}
	}
	return nil
}

// confirmHostChainTx confirms a host and every platform that runs it: Docker
// that Railway deploys ("via" the container) shows inside Railway only when
// Railway is on the Floor too.
func confirmHostChainTx(tx *sql.Tx, workspaceID, hostID string) error {
	seen := map[string]bool{}
	for hostID != "" && !seen[hostID] {
		seen[hostID] = true
		var service, status string
		var detectedBy sql.NullString
		if err := tx.QueryRow(`SELECT service,status,detected_by FROM infra_nodes WHERE id=? AND workspace_id=? AND category='platform'`, hostID, workspaceID).Scan(&service, &status, &detectedBy); err != nil {
			if err == sql.ErrNoRows {
				return nil
			}
			return err
		}
		if status == "dismissed" {
			return nil
		}
		if status == "proposed" {
			if _, err := tx.Exec(`UPDATE infra_nodes SET status='confirmed' WHERE id=? AND workspace_id=?`, hostID, workspaceID); err != nil {
				return err
			}
		}
		key := service
		var detected struct {
			Instance string `json:"instance"`
		}
		if detectedBy.Valid && json.Unmarshal([]byte(detectedBy.String), &detected) == nil && detected.Instance != "" {
			key = service + "#" + detected.Instance
		}
		var outer string
		err := tx.QueryRow(`SELECT c.infra_id FROM infra_contents c JOIN infra_nodes i ON i.id=c.infra_id
			WHERE c.workspace_id=? AND c.kind='hosts' AND json_extract(c.detail,'$.via')=? AND c.infra_id!=? AND i.category='platform'
			ORDER BY c.infra_id LIMIT 1`, workspaceID, key, hostID).Scan(&outer)
		if err == sql.ErrNoRows {
			return nil
		}
		if err != nil {
			return err
		}
		hostID = outer
	}
	return nil
}
