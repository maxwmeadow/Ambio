package indexer

import (
	"os"
	"path/filepath"
	"strings"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/hub"
)

// BenchmarkIndexRoot indexes the project AMBIO_INDEX_BENCH names, start to
// finish, into a fresh database: what a person waits for on first open.
//
// AMBIO_INDEX_BENCH_IGNORE may name a file listing excluded paths, one a line.
//
//	AMBIO_INDEX_BENCH=/path/to/project go test ./internal/indexer -run ^$ -bench IndexRoot -benchtime 3x
func BenchmarkIndexRoot(b *testing.B) {
	path := os.Getenv("AMBIO_INDEX_BENCH")
	if path == "" {
		b.Skip("set AMBIO_INDEX_BENCH to a project folder")
	}
	var ignored []string
	if list := os.Getenv("AMBIO_INDEX_BENCH_IGNORE"); list != "" {
		raw, err := os.ReadFile(list)
		if err != nil {
			b.Fatal(err)
		}
		ignored = strings.Split(strings.TrimSpace(string(raw)), "\n")
	}
	for i := 0; i < b.N; i++ {
		b.StopTimer()
		sqlDB, err := db.Open(filepath.Join(b.TempDir(), "bench.db"))
		if err != nil {
			b.Fatal(err)
		}
		root := db.Root{ID: "root", WorkspaceID: "ws", Path: path}
		if err := db.UpsertWorkspace(sqlDB, db.Workspace{ID: "ws", Name: "bench"}); err != nil {
			b.Fatal(err)
		}
		if err := db.UpsertRoot(sqlDB, root); err != nil {
			b.Fatal(err)
		}
		b.StartTimer()
		if err := IndexRoot(sqlDB, hub.New(), root, ignored); err != nil {
			b.Fatal(err)
		}
		b.StopTimer()
		sqlDB.Close()
	}
}
