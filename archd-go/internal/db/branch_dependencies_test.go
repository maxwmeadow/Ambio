package db

import "testing"

func TestSplitMapLayerKeepsRelatedEditsTogether(t *testing.T) {
	layer := MapLayer{
		"s/top/exists":   {To: "1"},
		"s/top/name":     {To: "Top"},
		"s/child/exists": {To: "1"},
		"s/child/parent": {To: "top"},
		"s/child/name":   {To: "Child"},
		"f/local.go":     {From: "existing", To: "child", Requires: map[string]string{"local.go": "original"}},
		"f/also.go":      {To: "child"},
		"f/separate.go":  {To: "existing"},
		"s/other/name":   {From: "Old", To: "Independent"},
		"f/seen.go":      {To: mapFileUnassigned},
	}
	ready, held := SplitMapLayer(layer, func(path, expected string) bool {
		return path != "local.go" || expected != "original"
	})
	if len(held) != 7 || len(ready) != 2 || ready["s/other/name"].To != "Independent" || ready["f/separate.go"].To != "existing" {
		t.Fatalf("unexpected partition: ready %v, held %v", ready, held)
	}
	if !held["f/local.go"].Equal(layer["f/local.go"]) {
		t.Fatal("lost the previous assignment or evidence")
	}
	ready, held = SplitMapLayer(layer, func(path, expected string) bool { return true })
	if len(held) != 0 || len(ready) != 9 {
		t.Fatalf("committed work did not become eligible: ready %v, held %v", ready, held)
	}
}

func TestSplitMapLayerLegacyFileStillNeedsCode(t *testing.T) {
	layer := MapLayer{"f/new.go": {To: "new"}, "s/new/name": {To: "New"}, "s/new/exists": {To: "1"}}
	ready, held := SplitMapLayer(layer, func(path, expected string) bool { return path != "new.go" })
	if len(ready) != 0 || !SameLayer(held, layer) {
		t.Fatalf("released legacy assignment without its file: %v", ready)
	}
}

func TestCaptureLayerPreservesUncommittedEvidence(t *testing.T) {
	old := MapLayer{"f/a.go": {From: "before", To: "after", Requires: map[string]string{"a.go": "expected"}}}
	parent := MapModel{"f/a.go": "other"}
	observed := map[string]bool{"a.go": true}
	if got := CaptureLayer(old, parent, MapModel{"f/a.go": "after"}, observed, nil); !SameLayer(got, old) {
		t.Fatalf("recapture lost evidence: %v", got)
	}
	changed := CaptureLayer(old, parent, MapModel{"f/a.go": "elsewhere"}, observed, nil)
	if e := changed["f/a.go"]; e.From != "before" || len(e.Requires) != 0 {
		t.Fatalf("a new decision inherited stale dependencies: %v", e)
	}
}

func TestAcceptIndexedFilesRespectsManualUnassignment(t *testing.T) {
	d := meaningFixture(t)
	must(t, RecordStructuralEvent(d, StructuralEvent{WorkspaceID: "ws", RootID: "root", Branch: "main", Kind: EventFileAssigned, SubjectID: "file", SubjectLabel: "manual.go"}))
	eligible := MapLayer{}
	target := MapModel{}
	for _, path := range []string{"indexed.go", "manual.go", "assigned.go"} {
		eligible[mapFileKey(path)] = LayerEntry{To: "incoming", Requires: map[string]string{path: "blob"}}
		target[mapFileKey(path)] = mapFileUnassigned
	}
	target["f/assigned.go"] = "local"
	must(t, AcceptIndexedFiles(d, "ws", "main", eligible, target))
	if eligible["f/indexed.go"].From != mapFileUnassigned || eligible["f/manual.go"].From != "" || eligible["f/assigned.go"].From != "" {
		t.Fatalf("confused the index with a user decision: %v", eligible)
	}
}
