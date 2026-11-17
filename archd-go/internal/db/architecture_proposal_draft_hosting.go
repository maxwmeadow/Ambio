package db

import (
	"encoding/json"
	"sort"
	"strings"
)

// UnhostedDraftSystem is a top-level draft system without a host whose files
// sit mostly in folders a host deploys. An agent mapping a single-deploy
// project (a site Railway builds and serves) tends to put only the server on
// the host; this is what tells it, before it commits, which systems it left
// off. The agent still decides: code a host never ships stays off it.
type UnhostedDraftSystem struct {
	SystemKey string `json:"systemKey"`
	Name      string `json:"name"`
	Host      string `json:"host"`
	HostID    string `json:"hostId"`
}

// hostingMajority matches the Floor's folder placement (hostingPlan.ts
// MAJORITY): the share of a system's files that must sit in a host's folders.
const hostingMajority = 0.6

// draftUnhostedSystems lists the top-level draft systems that a hosting node
// deploys by folder but that name no host, with the innermost such host.
func draftUnhostedSystems(reader proposalReader, draft *ArchitectureProposalDraft) ([]UnhostedDraftSystem, error) {
	parent := map[string]string{}
	var tops []DraftSystem
	for _, system := range draft.Systems {
		if system.ParentKey == "" {
			if strings.TrimSpace(system.Host) == "" {
				tops = append(tops, system)
			}
			continue
		}
		parent[system.SystemKey] = system.ParentKey
	}
	if len(tops) == 0 {
		return nil, nil
	}
	rootOf := func(key string) string {
		for seen := 0; parent[key] != "" && seen <= len(parent); seen++ {
			key = parent[key]
		}
		return key
	}
	files := map[string][]string{}
	for _, system := range draft.Systems {
		root := rootOf(system.SystemKey)
		files[root] = append(files[root], system.Files...)
	}

	type scope struct{ dir, file string }
	type host struct {
		id, name, key string
		scopes        []scope
	}
	rows, err := reader.Query(`SELECT id,name,service,COALESCE(detected_by,'') FROM infra_nodes
		WHERE workspace_id=? AND category='platform' AND subtype!='gateway' AND status!='dismissed' ORDER BY id`, draft.WorkspaceID)
	if err != nil {
		return nil, err
	}
	var hosts []*host
	byID := map[string]*host{}
	keys := map[string]bool{}
	for rows.Next() {
		var h host
		var service, detectedBy string
		if err := rows.Scan(&h.id, &h.name, &service, &detectedBy); err != nil {
			rows.Close()
			return nil, err
		}
		h.key = service
		var detected struct {
			Instance string `json:"instance"`
		}
		if json.Unmarshal([]byte(detectedBy), &detected) == nil && detected.Instance != "" {
			h.key = service + "#" + detected.Instance
		}
		hosts = append(hosts, &h)
		byID[h.id] = &h
		keys[h.key] = true
	}
	if err := rows.Close(); err != nil {
		return nil, err
	}
	if len(hosts) == 0 {
		return nil, nil
	}
	// A platform that names the files it runs (vercel.json functions) is not
	// also claiming the whole project because its config sits at the root.
	namesItsFiles := map[string]bool{}
	deps, err := reader.Query(`SELECT DISTINCT dst FROM dependencies WHERE workspace_id=? AND dst_type='infra' AND dependency_type='RUNS_ON' AND status!='dismissed'`, draft.WorkspaceID)
	if err != nil {
		return nil, err
	}
	for deps.Next() {
		var id string
		if err := deps.Scan(&id); err != nil {
			deps.Close()
			return nil, err
		}
		namesItsFiles[id] = true
	}
	if err := deps.Close(); err != nil {
		return nil, err
	}
	contents, err := reader.Query(`SELECT infra_id,COALESCE(detail,'') FROM infra_contents WHERE workspace_id=? AND kind='hosts'`, draft.WorkspaceID)
	if err != nil {
		return nil, err
	}
	for contents.Next() {
		var id, raw string
		if err := contents.Scan(&id, &raw); err != nil {
			contents.Close()
			return nil, err
		}
		h := byID[id]
		if h == nil {
			continue
		}
		var detail struct {
			Dir  *string `json:"dir"`
			File string  `json:"file"`
			Via  string  `json:"via"`
		}
		if json.Unmarshal([]byte(raw), &detail) != nil {
			continue
		}
		// Deployed through a container that is on the map: the container,
		// the innermost host, holds the code.
		if detail.Via != "" && keys[detail.Via] {
			continue
		}
		switch {
		case detail.File != "":
			h.scopes = append(h.scopes, scope{file: detail.File})
		case detail.Dir != nil:
			dir := strings.TrimSuffix(*detail.Dir, "/")
			if (dir == "." || dir == "") && namesItsFiles[h.id] {
				continue
			}
			h.scopes = append(h.scopes, scope{dir: dir})
		}
	}
	if err := contents.Close(); err != nil {
		return nil, err
	}

	var unhosted []UnhostedDraftSystem
	for _, system := range tops {
		paths := files[system.SystemKey]
		if len(paths) == 0 {
			continue
		}
		var best *host
		bestDepth := -1
		for _, h := range hosts {
			inside, depth := 0, -1
			for _, path := range paths {
				matched := -1
				for _, s := range h.scopes {
					switch {
					case s.file != "" && s.file == path:
						matched = max(matched, strings.Count(path, "/")+1)
					case s.file == "" && (s.dir == "." || s.dir == ""):
						matched = max(matched, 0)
					case s.file == "" && strings.HasPrefix(path, s.dir+"/"):
						matched = max(matched, strings.Count(s.dir, "/")+1)
					}
				}
				if matched >= 0 {
					inside++
					depth = max(depth, matched)
				}
			}
			if float64(inside)/float64(len(paths)) >= hostingMajority && depth > bestDepth {
				best, bestDepth = h, depth
			}
		}
		if best != nil {
			unhosted = append(unhosted, UnhostedDraftSystem{SystemKey: system.SystemKey, Name: system.Name, Host: best.name, HostID: best.id})
		}
	}
	sort.Slice(unhosted, func(i, j int) bool { return unhosted[i].Name < unhosted[j].Name })
	return unhosted, nil
}
