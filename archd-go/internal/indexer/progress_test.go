package indexer

import (
	"encoding/json"
	"errors"
	"fmt"
	"path/filepath"
	"sync"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/hub"
)

func TestIndexRootReportsEachPhaseInOrder(t *testing.T) {
	dir := t.TempDir()
	const files = 150 // more than one storeBatch
	for i := 0; i < files; i++ {
		writeFixtureFile(t, dir, fmt.Sprintf("src/m%d.ts", i),
			fmt.Sprintf("import { f%d } from './m%d'\nexport function f%d() { return f%d() }\n", (i+1)%files, (i+1)%files, i, (i+1)%files))
	}
	sqlDB, err := db.Open(filepath.Join(t.TempDir(), "data"))
	if err != nil {
		t.Fatal(err)
	}
	defer sqlDB.Close()
	root := db.Root{ID: "root", WorkspaceID: "ws", Path: dir}
	if err := db.UpsertWorkspace(sqlDB, db.Workspace{ID: "ws", Name: "progress"}); err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertRoot(sqlDB, root); err != nil {
		t.Fatal(err)
	}

	type report struct {
		Phase          string
		Indexed, Total int
	}
	var mu sync.Mutex
	var reports []report
	h := hub.New()
	h.SetTap(func(kind string, payload json.RawMessage) {
		if kind != "indexing:progress" {
			return
		}
		var r report
		if err := json.Unmarshal(payload, &r); err != nil {
			t.Error(err)
		}
		mu.Lock()
		reports = append(reports, r)
		mu.Unlock()
	})
	if err := IndexRoot(sqlDB, h, root, nil); err != nil {
		t.Fatal(err)
	}

	order := map[string]int{PhaseFinding: 0, PhaseReading: 1, PhaseLinking: 2}
	read := false
	for i, r := range reports {
		read = read || r == report{PhaseReading, files, files}
		if i == 0 {
			continue
		}
		previous := reports[i-1]
		if order[r.Phase] < order[previous.Phase] || (r.Phase == previous.Phase && r.Indexed < previous.Indexed) {
			t.Fatalf("progress went back: %+v after %+v", r, previous)
		}
	}
	if len(reports) == 0 || reports[0].Phase != PhaseFinding || !read || reports[len(reports)-1].Phase != PhaseLinking {
		t.Fatalf("want finding, all %d files read, then linking: %+v", files, reports)
	}

	stored, err := db.GetFilesByRoot(sqlDB, root.ID)
	if err != nil || len(stored) != files {
		t.Fatalf("stored %d files, want %d (%v)", len(stored), files, err)
	}
	imports, err := projectFileDependencies(sqlDB, root.ID)
	if err != nil || len(imports) != files {
		t.Fatalf("stored %d imports, want %d (%v)", len(imports), files, err)
	}
	calls, err := db.GetCallEdgesByRoot(sqlDB, root.ID)
	if err != nil || len(calls) != files {
		t.Fatalf("stored %d calls, want %d (%v)", len(calls), files, err)
	}
}

func TestARefusedItemCostsOnlyItself(t *testing.T) {
	items := make([]int, storeBatch+5)
	for i := range items {
		items[i] = i
	}
	stored := map[int]bool{}
	var failed []int
	storeInBatches(items, func(batch []int) error {
		for _, item := range batch {
			if item == 7 {
				return errors.New("refused")
			}
		}
		for _, item := range batch {
			stored[item] = true
		}
		return nil
	}, func(item int, _ error) { failed = append(failed, item) })
	if len(stored) != len(items)-1 || len(failed) != 1 || failed[0] != 7 {
		t.Fatalf("stored %d of %d, failed %v", len(stored), len(items), failed)
	}
}
