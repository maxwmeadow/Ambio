package db

import "strings"

// RootSystemColors is the curated swatch order (systemColors.ts
// CURATED_SYSTEM_COLORS). A mapped root system the agent leaves uncolored
// takes the first one no other root in its proposal uses.
var RootSystemColors = []string{"#3b6ea5", "#3c7d76", "#5a7d4f", "#a06a34", "#b0513c", "#8a5a67", "#5b58b0", "#58656b"}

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

// draftRootColors gives every top-level draft system a color: the agent's
// own when it chose one, otherwise the next curated color no other root
// has, cycling once all are taken.
func draftRootColors(systems []DraftSystem) map[string]string {
	colors := map[string]string{}
	used := map[string]bool{}
	for _, system := range systems {
		if system.ParentKey != "" {
			continue
		}
		if color, ok := NormalizeSystemColor(system.Color); ok {
			colors[system.SystemKey] = color
			used[color] = true
		}
	}
	next := 0
	for _, system := range systems {
		if system.ParentKey != "" || colors[system.SystemKey] != "" {
			continue
		}
		color := ""
		for tries := 0; tries < len(RootSystemColors); tries++ {
			candidate := RootSystemColors[(next+tries)%len(RootSystemColors)]
			if !used[candidate] {
				color = candidate
				next = (next + tries + 1) % len(RootSystemColors)
				break
			}
		}
		if color == "" {
			color = RootSystemColors[next]
			next = (next + 1) % len(RootSystemColors)
		}
		colors[system.SystemKey] = color
		used[color] = true
	}
	return colors
}
