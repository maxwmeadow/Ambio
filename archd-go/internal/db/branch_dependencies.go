package db

import "path/filepath"

// AcceptIndexedFiles handles the interval between Git bringing in a new
// file and the automatic merge retry. Indexing placed it in Unsorted, which
// is not a competing choice. Keep a real assignment or unassignment for
// review. Only call this on a layer that is coming in.
func AcceptIndexedFiles(r Reader, workspaceID, into string, eligible MapLayer, target MapModel) error {
	candidates := map[string]string{}
	for key, entry := range eligible {
		path, file := MapKeyFile(key)
		if file && entry.From == "" && target[key] == mapFileUnassigned {
			candidates[path] = key
		}
	}
	if len(candidates) == 0 {
		return nil
	}
	rows, err := r.Query(`SELECT DISTINCT subject_label FROM structural_events
		WHERE workspace_id=? AND branch=? AND kind=?`, workspaceID, into, EventFileAssigned)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var path string
		if err := rows.Scan(&path); err != nil {
			return err
		}
		delete(candidates, filepath.ToSlash(path))
	}
	if err := rows.Err(); err != nil {
		return err
	}
	for _, key := range candidates {
		entry := eligible[key]
		entry.From = mapFileUnassigned
		eligible[key] = entry
	}
	return nil
}

// MapDependencyPaths indexes only new decisions by the files they concern.
// A rename or deletion can depend on an existing member even when no file
// assignment changed. Plain sightings of unassigned files are not decisions.
func MapDependencyPaths(old, next MapLayer, before, live MapModel) map[string][]string {
	paths := map[string][]string{}
	systems := map[string][]string{}
	for key, entry := range next {
		if previous, ok := old[key]; ok && previous.To == entry.To {
			continue
		}
		if path, ok := MapKeyFile(key); ok {
			if entry.From != "" || entry.To != mapFileUnassigned {
				paths[path] = append(paths[path], key)
			}
		} else if id, _, ok := MapKeySystem(key); ok {
			systems[id] = append(systems[id], key)
		}
	}
	if len(systems) == 0 {
		return paths
	}
	for _, model := range []MapModel{before, live} {
		for key, value := range model {
			if keys := systems[value]; len(keys) > 0 {
				if path, ok := MapKeyFile(key); ok {
					paths[path] = append(paths[path], keys...)
				}
			}
		}
	}
	return paths
}

// SplitMapLayer keeps a changed system together with its fields, placements
// and nesting edits. A system that has no edits of its own does not tie all
// its files together. The callback says whether the code of a file, as the
// decision saw it at the commit since, arrived with the merge. An empty
// expected blob asks only whether an assignment is usable.
func SplitMapLayer(layer MapLayer, ready func(path, blob, since string) bool) (MapLayer, MapLayer) {
	members := map[string][]string{}
	links := map[string][]string{}
	held := MapLayer{}
	var queue []string
	hold := func(key string) {
		if _, ok := held[key]; !ok {
			held[key] = layer[key]
			queue = append(queue, key)
		}
	}
	for key, entry := range layer {
		if id, _, ok := MapKeySystem(key); ok {
			members[id] = append(members[id], key)
		}
		for path, blob := range entry.Requires {
			if !ready(path, blob, entry.Since) {
				hold(key)
				break
			}
		}
	}
	// Connect each field to a representative of its system. Connect
	// assignments and moves to both their old and their new owners.
	link := func(key, id string) {
		if group := members[id]; len(group) > 0 && key != group[0] {
			links[key] = append(links[key], group[0])
			links[group[0]] = append(links[group[0]], key)
		}
	}
	for key, entry := range layer {
		if path, ok := MapKeyFile(key); ok {
			if entry.From == "" && entry.To == mapFileUnassigned {
				continue
			}
			if !ready(path, "", entry.Since) {
				hold(key)
			}
			link(key, MapFileSystem(entry.From))
			link(key, MapFileSystem(entry.To))
		} else if id, field, ok := MapKeySystem(key); ok {
			link(key, id)
			if field == "parent" {
				link(key, entry.From)
				link(key, entry.To)
			}
		}
	}
	for i := 0; i < len(queue); i++ {
		for _, key := range links[queue[i]] {
			hold(key)
		}
	}
	eligible := MapLayer{}
	for key, entry := range layer {
		if _, blocked := held[key]; !blocked {
			if _, file := MapKeyFile(key); file && entry.From == "" && entry.To == mapFileUnassigned {
				continue
			}
			eligible[key] = entry
		}
	}
	return eligible, held
}
