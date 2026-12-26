package db

// JoinSameSystems treats a system a branch made as the target's own when the
// target has since gained one of the same name in the same place. Someone
// made it on both sides, and a map cannot hold two. The target keeps its
// system and its words; the branch's files and systems go into it.
func JoinSameSystems(layer MapLayer, target MapModel) MapLayer {
	existing := map[siblingKey]string{}
	for _, id := range target.SystemIDs() {
		// A system the branch renames, moves or deletes leaves its place.
		changed := false
		for _, field := range []string{"exists", "name", "parent"} {
			entry, ok := layer[mapSystemKey(id, field)]
			changed = changed || ok && entry.To != target[mapSystemKey(id, field)]
		}
		if !changed {
			existing[siblingKey{target[mapSystemKey(id, "parent")], target.Name(id)}] = id
		}
	}
	created := map[string]bool{}
	for key, entry := range layer {
		if id, field, ok := MapKeySystem(key); ok && field == "exists" && entry.To != "" && !target.has(id) {
			created[id] = true
		}
	}
	same := map[string]string{}
	into := func(id string) string {
		if joined, ok := same[id]; ok {
			return joined
		}
		return id
	}
	// Joining a system can make the ones inside it siblings of the target's.
	for found := true; found; {
		found = false
		for id := range created {
			if _, done := same[id]; done {
				continue
			}
			place := siblingKey{into(layer[mapSystemKey(id, "parent")].To), layer[mapSystemKey(id, "name")].To}
			if twin, ok := existing[place]; ok {
				same[id], found = twin, true
			}
		}
	}
	if len(same) == 0 {
		return layer
	}
	joined := MapLayer{}
	for key, entry := range layer {
		if id, field, ok := MapKeySystem(key); ok {
			if _, gone := same[id]; gone {
				continue
			}
			if field == "parent" {
				entry.From, entry.To = into(entry.From), into(entry.To)
			}
		} else if _, ok := MapKeyFile(key); ok {
			entry.From, entry.To = into(entry.From), into(entry.To)
		}
		if entry.From != entry.To {
			joined[key] = entry
		}
	}
	return joined
}
