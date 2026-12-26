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
	ready, held := SplitMapLayer(layer, func(path, expected, _ string) bool {
		return path != "local.go" || expected != "original"
	})
	if len(held) != 7 || len(ready) != 2 || ready["s/other/name"].To != "Independent" || ready["f/separate.go"].To != "existing" {
		t.Fatalf("unexpected partition: ready %v, held %v", ready, held)
	}
	if !held["f/local.go"].Equal(layer["f/local.go"]) {
		t.Fatal("lost the previous assignment or evidence")
	}
	ready, held = SplitMapLayer(layer, func(path, expected, _ string) bool { return true })
	if len(held) != 0 || len(ready) != 9 {
		t.Fatalf("committed work did not become eligible: ready %v, held %v", ready, held)
	}
}

func TestSplitMapLayerLegacyFileStillNeedsCode(t *testing.T) {
	layer := MapLayer{"f/new.go": {To: "new"}, "s/new/name": {To: "New"}, "s/new/exists": {To: "1"}}
	ready, held := SplitMapLayer(layer, func(path, expected, _ string) bool { return path != "new.go" })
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

func TestLayerOverCarriesTheBranchesBetween(t *testing.T) {
	maps := map[string]BranchMap{
		"main":    {Branch: "main"},
		"session": {Branch: "session", Parent: "main", Layer: MapLayer{"s/a/name": {From: "A", To: "B"}, "s/n/exists": {To: "1"}, "s/x/name": {From: "X", To: "Y"}}},
		"feature": {Branch: "feature", Parent: "session", Layer: MapLayer{"s/a/name": {From: "B", To: "C", Since: "c1"}, "s/x/name": {From: "Y", To: "X"}}},
	}
	got := LayerOver(maps, "feature", "main")
	want := MapLayer{"s/a/name": {From: "A", To: "C", Since: "c1"}, "s/n/exists": {To: "1"}}
	if !SameLayer(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
	if !SameLayer(LayerOver(maps, "feature", "session"), maps["feature"].Layer) || !SameLayer(LayerOver(maps, "feature", "elsewhere"), maps["feature"].Layer) {
		t.Fatal("the branch's own layer changed")
	}
	aside := maps["session"]
	aside.Dismissed = true
	maps["session"] = aside
	if !SameLayer(LayerOver(maps, "feature", "main"), maps["feature"].Layer) {
		t.Fatal("a map set aside came in with a branch made from it")
	}
}

func TestTheSameSystemMadeOnBothBranchesIsOne(t *testing.T) {
	target := MapModel{"s/t/exists": "1", "s/t/name": "Terrain",
		"s/start/exists": "1", "s/start/name": "Colony Start", "s/start/parent": "t", "s/start/description": "Main's words"}
	layer := MapLayer{
		"s/mine/exists": {To: "1"}, "s/mine/name": {To: "Colony Start"}, "s/mine/parent": {To: "t"}, "s/mine/description": {To: "Mine"},
		"s/inner/exists": {To: "1"}, "s/inner/name": {To: "Colony Start"}, "s/inner/parent": {To: "mine"},
		"f/start.go": {From: "~", To: "mine"},
	}
	want := MapLayer{
		"s/inner/exists": {To: "1"}, "s/inner/name": {To: "Colony Start"}, "s/inner/parent": {To: "start"},
		"f/start.go": {From: "~", To: "start"},
	}
	if got := JoinSameSystems(layer, target); !SameLayer(got, want) {
		t.Fatalf("got %v", got)
	}
	// Moving the target's own out of the way leaves room for the new one.
	layer["s/start/name"] = LayerEntry{From: "Colony Start", To: "Old Start"}
	if got := JoinSameSystems(layer, target); !SameLayer(got, layer) {
		t.Fatalf("joined a system whose twin moves away: %v", got)
	}
}
