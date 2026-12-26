package indexer

import (
	"testing"

	"ambio.local/archd/internal/db"
)

func TestDiffRelationshipChangesFunctionLifecycle(t *testing.T) {
	call := db.CallEdge{
		CallerFile: "service", CallerSymbol: "build",
		CalleeFile: "store", CalleeSymbol: "save", CallCount: 1,
	}
	calledTwice := call
	calledTwice.CallCount = 2

	added := diffRelationshipChanges(nil, nil, nil, []db.CallEdge{call})
	if len(added) != 1 || added[0].Change != "added" || added[0].CalleeSymbol != "save" {
		t.Fatalf("expected one added call, got %#v", added)
	}
	removed := diffRelationshipChanges(nil, nil, []db.CallEdge{call}, nil)
	if len(removed) != 1 || removed[0].Change != "removed" {
		t.Fatalf("expected one removed call, got %#v", removed)
	}
	// Still connected, so nothing about the architecture changed.
	if kept := diffRelationshipChanges(nil, nil, []db.CallEdge{call}, []db.CallEdge{calledTwice}); len(kept) != 0 {
		t.Fatalf("a call that is still there was reported as a change: %#v", kept)
	}
}

func TestDiffRelationshipChangesCarriesTheImport(t *testing.T) {
	dep := db.Dependency{
		ID: "import", Src: "service", Dst: "models",
		DependencyType: "IMPORTS",
	}
	added := diffRelationshipChanges(nil, []db.Dependency{dep}, nil, nil)
	if len(added) != 1 || added[0].Dependency == nil || added[0].Change != "added" {
		t.Fatalf("expected semantic import addition, got %#v", added)
	}

	removed := diffRelationshipChanges([]db.Dependency{dep}, nil, nil, nil)
	if len(removed) != 1 || removed[0].DependencyID != "import" || removed[0].Change != "removed" {
		t.Fatalf("expected semantic import removal, got %#v", removed)
	}
}
