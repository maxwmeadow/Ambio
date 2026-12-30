package db

import (
	"database/sql"
	"encoding/json"
	"sort"
	"strings"
)

// Every system shows a color: its own, or a shade of the nearest system above
// it that has one. So a system nothing above it colors is given a color of its
// own wherever it comes from: mapping, a person, an agent, or a move out of
// the system it took its shade from. Repository frames stay neutral, and what
// is directly inside one counts as top level. A color a person clears stays
// clear.

// RootSystemColors is the curated swatch order (systemColors.ts
// CURATED_SYSTEM_COLORS) without Slate, which on a dark map looks like a
// system that has no color. A person can still pick it.
var RootSystemColors = []string{"#3b6ea5", "#3c7d76", "#5a7d4f", "#a06a34", "#b0513c", "#8a5a67", "#5b58b0"}

// NormalizeSystemColor returns a lowercase #rrggbb for #rgb or #rrggbb.
func NormalizeSystemColor(raw string) (string, bool) {
	trimmed := strings.TrimSpace(raw)
	if !strings.HasPrefix(trimmed, "#") {
		return "", false
	}
	hex := strings.ToLower(trimmed[1:])
	if len(hex) == 3 {
		hex = string([]byte{hex[0], hex[0], hex[1], hex[1], hex[2], hex[2]})
	}
	if len(hex) != 6 {
		return "", false
	}
	for i := 0; i < len(hex); i++ {
		c := hex[i]
		if !((c >= '0' && c <= '9') || (c >= 'a' && c <= 'f')) {
			return "", false
		}
	}
	return "#" + hex, true
}

// nextRootColor is the curated color fewest systems have, the earliest swatch
// when several tie. counts comes from countSystemColors.
func nextRootColor(counts map[string]int) string {
	best := RootSystemColors[0]
	for _, color := range RootSystemColors[1:] {
		if counts[color] < counts[best] {
			best = color
		}
	}
	return best
}

func countSystemColors(systems []System) map[string]int {
	counts := map[string]int{}
	for _, system := range systems {
		if color, ok := NormalizeSystemColor(stringOf(system.Color)); ok {
			counts[color]++
		}
	}
	return counts
}

func systemsByID(systems []System) map[string]*System {
	byID := make(map[string]*System, len(systems))
	for i := range systems {
		byID[systems[i].ID] = &systems[i]
	}
	return byID
}

// needsOwnColor reports whether a system under parentID has no color to take
// a shade of: everything above it is a repository frame without one.
func needsOwnColor(parentID *string, systems map[string]*System) bool {
	seen := map[string]bool{}
	for id := stringOf(parentID); id != "" && !seen[id]; {
		seen[id] = true
		parent, ok := systems[id]
		if !ok || parent.Kind != "repository" || stringOf(parent.Color) != "" {
			return false
		}
		id = stringOf(parent.ParentID)
	}
	return true
}

// giveColor gives a system a color when it has none to show, and returns the
// color it gave. An undo puts back what was there, so it gives none.
func (b *meaningBatch) giveColor(system *System) string {
	if b.undoing != 0 || system.Kind == "repository" || stringOf(system.Color) != "" ||
		!needsOwnColor(system.ParentID, b.systems) {
		return ""
	}
	counts := map[string]int{}
	for _, other := range b.systems {
		if color, ok := NormalizeSystemColor(stringOf(other.Color)); ok {
			counts[color]++
		}
	}
	color := nextRootColor(counts)
	system.Color = &color
	return color
}

// takeColorsBack removes the colors an edit gave, before its undo. One the
// person has changed since is theirs and stays. The undo writes the systems.
func (b *meaningBatch) takeColorsBack(given map[string]string) {
	for id, color := range given {
		if system, ok := b.systems[id]; ok && stringOf(system.Color) == color {
			system.Color = nil
		}
	}
}

// meaningColor sets a color exactly as a merged branch map has it. It is
// presentation, so it is not journaled, and no endpoint offers it.
const meaningColor = "color"

func (b *meaningBatch) recolor(systemID string, color *string) (bool, error) {
	system, err := b.system(systemID)
	if err != nil {
		return false, err
	}
	if sameText(system.Color, color) {
		return false, nil
	}
	system.Color = color
	return true, b.writeSystem(system)
}

// draftRootColors gives every top-level draft system a color: the agent's own
// when it chose one, otherwise the least used one. used counts the colors
// already on the map.
func draftRootColors(systems []DraftSystem, used map[string]int) map[string]string {
	colors := map[string]string{}
	for _, system := range systems {
		if system.ParentKey != "" {
			continue
		}
		if color, ok := NormalizeSystemColor(system.Color); ok {
			colors[system.SystemKey] = color
			used[color]++
		}
	}
	for _, system := range systems {
		if system.ParentKey != "" || colors[system.SystemKey] != "" {
			continue
		}
		color := nextRootColor(used)
		colors[system.SystemKey] = color
		used[color]++
	}
	return colors
}

// colorUncoloredSystems is schema 27's one-time pass over maps made when only
// mapping gave colors. A system gets the same color on every branch, so the
// branches do not differ over it. Later upgrades leave cleared colors alone.
func colorUncoloredSystems(database *sql.DB) error {
	var version int
	if err := database.QueryRow("PRAGMA user_version").Scan(&version); err != nil {
		return err
	}
	if version >= 27 {
		return nil
	}
	workspaces, err := queryStrings(database, `SELECT id FROM workspaces ORDER BY id`)
	if err != nil {
		return err
	}
	tx, err := database.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck
	for _, workspaceID := range workspaces {
		if err := colorWorkspaceTx(tx, workspaceID); err != nil {
			return err
		}
	}
	return tx.Commit()
}

func colorWorkspaceTx(tx *sql.Tx, workspaceID string) error {
	live, err := GetSystems(tx, workspaceID)
	if err != nil {
		return err
	}
	sort.Slice(live, func(i, j int) bool {
		return live[i].CreatedAt < live[j].CreatedAt || (live[i].CreatedAt == live[j].CreatedAt && live[i].ID < live[j].ID)
	})
	byID, counts, chosen := systemsByID(live), countSystemColors(live), map[string]string{}
	choose := func(id string) string {
		if chosen[id] == "" {
			chosen[id] = nextRootColor(counts)
			counts[chosen[id]]++
		}
		return chosen[id]
	}
	for i := range live {
		system := &live[i]
		if system.Kind == "repository" || stringOf(system.Color) != "" || !needsOwnColor(system.ParentID, byID) {
			continue
		}
		color := choose(system.ID)
		system.Color = &color
		if _, err := tx.Exec(`UPDATE systems SET color=? WHERE id=? AND workspace_id=?`, color, system.ID, workspaceID); err != nil {
			return err
		}
	}

	branches, err := GetBranchMaps(tx, workspaceID)
	if err != nil {
		return err
	}
	for _, name := range parentsFirst(branches) {
		row := branches[name]
		if !colorLayer(row.Layer, readBranchLayers(branches, name), workspaceID, byID, choose) {
			continue
		}
		if err := SaveBranchMap(tx, row); err != nil {
			return err
		}
	}

	roots, err := queryStrings(tx, `SELECT n.root_id FROM nested_branch_maps n JOIN roots r ON r.id=n.root_id WHERE r.workspace_id=? ORDER BY n.root_id`, workspaceID)
	if err != nil {
		return err
	}
	for _, rootID := range roots {
		state, err := readNestedMap(tx, rootID)
		if err != nil {
			return err
		}
		if state == nil {
			continue
		}
		changed := false
		for _, repos := range []map[string]*repositoryMap{state.Repos, state.Released} {
			folders := make([]string, 0, len(repos))
			for folder := range repos {
				folders = append(folders, folder)
			}
			sort.Strings(folders)
			for _, folder := range folders {
				repo := repos[folder]
				layers := map[string]BranchMap{}
				for name, row := range repo.Branches {
					layers[name] = BranchMap{Parent: row.Parent, Layer: row.Layer}
				}
				for _, name := range parentsFirst(layers) {
					if colorLayer(layers[name].Layer, repo.resolve(name), workspaceID, byID, choose) {
						changed = true
					}
				}
			}
		}
		if !changed {
			continue
		}
		data, err := json.Marshal(state)
		if err != nil {
			return err
		}
		if _, err := tx.Exec("UPDATE nested_branch_maps SET state_json=? WHERE root_id=?", string(data), rootID); err != nil {
			return err
		}
	}
	return nil
}

// colorLayer adds to a branch's layer the colors its resolved map lacks. A
// nested repository's map can sit in systems only the live map has.
func colorLayer(layer MapLayer, model MapModel, workspaceID string, live map[string]*System, choose func(string) string) bool {
	if layer == nil {
		return false
	}
	systems := make(map[string]*System, len(live))
	for id, system := range live {
		systems[id] = system
	}
	ids := model.SystemIDs()
	for _, id := range ids {
		system := systemFromMap(model, id, workspaceID)
		systems[id] = &system
	}
	changed := false
	for _, id := range ids {
		system := systems[id]
		if system.Kind == "repository" || stringOf(system.Color) != "" || !needsOwnColor(system.ParentID, systems) {
			continue
		}
		color, key := choose(id), mapSystemKey(id, "color")
		entry := layer[key]
		entry.To = color
		layer[key] = entry
		changed = true
	}
	return changed
}

// parentsFirst orders branches so each comes after the one it was cut from.
func parentsFirst(branches map[string]BranchMap) []string {
	depth := func(name string) int {
		seen := map[string]bool{}
		for current := name; current != "" && !seen[current]; current = branches[current].Parent {
			seen[current] = true
		}
		return len(seen)
	}
	names := make([]string, 0, len(branches))
	for name := range branches {
		names = append(names, name)
	}
	sort.Slice(names, func(i, j int) bool {
		di, dj := depth(names[i]), depth(names[j])
		return di < dj || (di == dj && names[i] < names[j])
	})
	return names
}

func queryStrings(r Reader, query string, args ...any) ([]string, error) {
	rows, err := r.Query(query, args...)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var values []string
	for rows.Next() {
		var value string
		if err := rows.Scan(&value); err != nil {
			return nil, err
		}
		values = append(values, value)
	}
	return values, rows.Err()
}
