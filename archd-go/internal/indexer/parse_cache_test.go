package indexer

import (
	"database/sql"
	"fmt"
	"os"
	"path/filepath"
	"sort"
	"testing"
	"time"

	"ambio.local/archd/internal/db"
)

func callEdges(t *testing.T, sqlDB *sql.DB, root db.Root) []string {
	t.Helper()
	files, err := db.GetFilesByRoot(sqlDB, root.ID)
	if err != nil {
		t.Fatal(err)
	}
	byID := map[string]string{}
	for _, file := range files {
		byID[file.ID] = file.RelPath
	}
	calls, err := db.GetCallEdgesByRoot(sqlDB, root.ID)
	if err != nil {
		t.Fatal(err)
	}
	var edges []string
	for _, call := range calls {
		edges = append(edges, fmt.Sprintf("%s %s -> %s %s ×%d", byID[call.CallerFile], call.CallerSymbol, byID[call.CalleeFile], call.CalleeSymbol, call.CallCount))
	}
	sort.Strings(edges)
	return edges
}

// settle dates every source file before the window in which a parse is not kept.
func settle(t *testing.T, root db.Root) {
	t.Helper()
	old := time.Now().Add(-time.Hour)
	err := filepath.WalkDir(root.Path, func(path string, entry os.DirEntry, err error) error {
		if err != nil || entry.IsDir() {
			return err
		}
		return os.Chtimes(path, old, old)
	})
	if err != nil {
		t.Fatal(err)
	}
}

// Files that are not parsed again must still resolve against what was added,
// renamed and deleted elsewhere, exactly as a fresh index resolves them.
func TestReindexingWithKeptParsesMatchesAFreshIndex(t *testing.T) {
	sqlDB, root, h := journalFixture(t)
	t.Cleanup(func() { ForgetCheckout(root.ID) })
	writeBatchFile(t, root, "src/store.ts", "export function save() { return 1 }\n")
	writeBatchFile(t, root, "src/api.ts", "import { save } from './store'\nimport { fresh } from './fresh'\nexport function handle() { return save() + fresh() }\n")
	writeBatchFile(t, root, "Shop/Order.cs", "namespace Shop;\npublic class Order { Cart cart = new Cart(); }\n")
	settle(t, root)
	if err := IndexRoot(sqlDB, h, root, nil); err != nil {
		t.Fatal(err)
	}
	if kept := len(parseCache.roots[root.ID]); kept != 3 {
		t.Fatalf("kept %d parses, want 3", kept)
	}

	matches := func(step string) {
		t.Helper()
		freshDB, freshRoot, freshHub := journalFixture(t)
		freshRoot.ID, freshRoot.Path = "fresh", root.Path
		if err := db.UpsertRoot(freshDB, freshRoot); err != nil {
			t.Fatal(err)
		}
		if err := IndexRoot(freshDB, freshHub, freshRoot, nil); err != nil {
			t.Fatal(err)
		}
		ForgetCheckout(freshRoot.ID)
		if got, want := importEdges(t, sqlDB, root), importEdges(t, freshDB, freshRoot); !equalStrings(got, want) {
			t.Fatalf("%s: imports = %v, a fresh index has %v", step, got, want)
		}
		if got, want := callEdges(t, sqlDB, root), callEdges(t, freshDB, freshRoot); !equalStrings(got, want) {
			t.Fatalf("%s: calls = %v, a fresh index has %v", step, got, want)
		}
	}
	reindex := func(path string) {
		t.Helper()
		if err := ReindexFile(sqlDB, h, root, path); err != nil {
			t.Fatal(err)
		}
	}

	fresh := writeBatchFile(t, root, "src/fresh.ts", "export function fresh() { return 2 }\n")
	reindex(fresh)
	matches("a new file")
	if len(importEdges(t, sqlDB, root)) != 2 {
		t.Fatalf("imports = %v, want the new file imported", importEdges(t, sqlDB, root))
	}
	reindex(writeBatchFile(t, root, "Shop/Cart.cs", "namespace Shop;\npublic class Cart { }\n"))
	matches("a new C# type")
	reindex(writeBatchFile(t, root, "src/store.ts", "export function store() { return 1 }\n"))
	matches("a renamed symbol")
	reindex(writeBatchFile(t, root, "Shop/Order.cs", "namespace Shop;\npublic class Order { Cart cart = null; }\n"))
	matches("a C# body")
	if err := os.Remove(fresh); err != nil {
		t.Fatal(err)
	}
	if err := RemoveFile(sqlDB, h, root, fresh); err != nil {
		t.Fatal(err)
	}
	matches("a deleted file")

	ForgetCheckout(root.ID)
	if _, ok := parseCache.roots[root.ID]; ok {
		t.Error("parses kept for a project that was closed")
	}
}

// A file rewritten since its parse is parsed again, and one written moments
// before it is never kept: the next write could leave the same size and time.
func TestParsesAreKeptOnlyForUnchangedFiles(t *testing.T) {
	sqlDB, root, h := journalFixture(t)
	t.Cleanup(func() { ForgetCheckout(root.ID) })
	edited := writeBatchFile(t, root, "src/edited.ts", "export function a() { return one() }\n")
	writeBatchFile(t, root, "src/targets.ts", "export function one() {}\nexport function two() {}\n")
	settle(t, root)
	recent := writeBatchFile(t, root, "src/recent.ts", "export function b() { return one() }\n")
	if err := IndexRoot(sqlDB, h, root, nil); err != nil {
		t.Fatal(err)
	}
	if _, kept := parseCache.roots[root.ID][recent]; kept {
		t.Error("kept the parse of a file written just before it")
	}
	// Same size, so only its time tells. The watcher has not reported it.
	writeBatchFile(t, root, "src/edited.ts", "export function a() { return two() }\n")
	if err := ReindexFile(sqlDB, h, root, writeBatchFile(t, root, "src/new.ts", "export function c() {}\n")); err != nil {
		t.Fatal(err)
	}
	want := []string{"src/edited.ts a -> src/targets.ts two ×1", "src/recent.ts b -> src/targets.ts one ×1"}
	if got := callEdges(t, sqlDB, root); !equalStrings(got, want) {
		t.Fatalf("calls = %v, want %v (%s)", got, want, edited)
	}
}
