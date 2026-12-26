package indexer

import (
	"sort"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/hub"
)

// FileUpdatePatch preserves the semantic file payload and tells the Living
// Canvas whether the watcher proved a real content change.
type FileUpdatePatch struct {
	File    *db.File `json:"file"`
	Change  string   `json:"change"` // created|updated
	Animate bool     `json:"animate"`
	TraceID string   `json:"traceId,omitempty"`
}

// FileDeletePatch is a tombstone: the renderer keeps the existing card just
// long enough to perform its red exit before removing it from local state.
type FileDeletePatch struct {
	ID      string `json:"id"`
	RelPath string `json:"relPath"`
	TraceID string `json:"traceId,omitempty"`
}

// RelationshipChange is a cross-file relationship that came or went, for the
// journal. CALLS carries symbol names; IMPORTS uses only the file endpoints,
// and carries what the renderer needs to keep its own imports current.
type RelationshipChange struct {
	Src          string         `json:"src"`
	Dst          string         `json:"dst"`
	OriginID     string         `json:"originId,omitempty"`
	Relationship string         `json:"relationship"` // CALLS|IMPORTS
	Change       string         `json:"change"`       // added|removed
	CallerSymbol string         `json:"-"`
	CalleeSymbol string         `json:"-"`
	Dependency   *db.Dependency `json:"dependency,omitempty"`
	DependencyID string         `json:"dependencyId,omitempty"`
}

func dependencyKey(dep db.Dependency) string {
	return dep.Src + "\x00" + dep.Dst + "\x00" + dep.DependencyType
}

func callKey(edge db.CallEdge) string {
	return edge.CallerFile + "\x00" + edge.CallerSymbol + "\x00" +
		edge.CalleeFile + "\x00" + edge.CalleeSymbol
}

// diffRelationshipChanges lists the static imports and resolved function calls
// that came or went. A call that is still there is no change, however much the
// functions at its ends were edited.
func diffRelationshipChanges(
	beforeDeps, afterDeps []db.Dependency,
	beforeCalls, afterCalls []db.CallEdge,
) []RelationshipChange {
	var changes []RelationshipChange
	callsNotIn := func(calls, others []db.CallEdge, change string) {
		known := make(map[string]bool, len(others))
		for _, edge := range others {
			known[callKey(edge)] = true
		}
		for _, edge := range calls {
			if key := callKey(edge); !known[key] {
				known[key] = true
				changes = append(changes, RelationshipChange{
					Src: edge.CallerFile, Dst: edge.CalleeFile,
					Relationship: "CALLS", Change: change,
					CallerSymbol: edge.CallerSymbol, CalleeSymbol: edge.CalleeSymbol,
				})
			}
		}
	}
	callsNotIn(afterCalls, beforeCalls, "added")
	callsNotIn(beforeCalls, afterCalls, "removed")

	beforeDepByKey := make(map[string]db.Dependency, len(beforeDeps))
	afterDepByKey := make(map[string]db.Dependency, len(afterDeps))
	for _, dep := range beforeDeps {
		beforeDepByKey[dependencyKey(dep)] = dep
	}
	for _, dep := range afterDeps {
		afterDepByKey[dependencyKey(dep)] = dep
	}
	for key, dep := range afterDepByKey {
		if _, exists := beforeDepByKey[key]; exists {
			continue
		}
		copy := dep
		changes = append(changes, RelationshipChange{
			Src: dep.Src, Dst: dep.Dst, Relationship: dep.DependencyType,
			Change: "added", Dependency: &copy,
		})
	}
	for key, dep := range beforeDepByKey {
		if _, exists := afterDepByKey[key]; exists {
			continue
		}
		changes = append(changes, RelationshipChange{
			Src: dep.Src, Dst: dep.Dst, Relationship: dep.DependencyType,
			Change: "removed", DependencyID: dep.ID,
		})
	}

	sort.Slice(changes, func(i, j int) bool {
		left := changes[i].Src + "\x00" + changes[i].Dst + "\x00" +
			changes[i].Relationship + "\x00" + changes[i].CallerSymbol + "\x00" + changes[i].Change
		right := changes[j].Src + "\x00" + changes[j].Dst + "\x00" +
			changes[j].Relationship + "\x00" + changes[j].CallerSymbol + "\x00" + changes[j].Change
		return left < right
	})
	return changes
}

// broadcastImportChanges tells the renderer which imports came or went. Calls
// are journaled only: the renderer asks for a file's calls when it shows them.
func broadcastImportChanges(h *hub.Hub, root db.Root, relationships []RelationshipChange, originID string) {
	for _, relationship := range relationships {
		if relationship.Dependency == nil && relationship.DependencyID == "" {
			continue
		}
		relationship.OriginID = originID
		h.BroadcastPatch(map[string]any{"workspaceId": root.WorkspaceID,
			"type": "relationship:changed", "payload": relationship,
		})
	}
}
