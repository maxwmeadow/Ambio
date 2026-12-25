package indexer

import (
	"fmt"
	"io"
	"log"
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

// BenchmarkReindexFile is what one save costs in the project
// AMBIO_INDEX_BENCH names. It edits a file of its own there and removes it.
//
//	AMBIO_INDEX_BENCH=/path/to/project go test ./internal/indexer -run ^$ -bench ReindexFile -benchtime 5x
func BenchmarkReindexFile(b *testing.B) {
	path := os.Getenv("AMBIO_INDEX_BENCH")
	if path == "" {
		b.Skip("set AMBIO_INDEX_BENCH to a project folder")
	}
	log.SetOutput(io.Discard)
	b.Cleanup(func() { log.SetOutput(os.Stderr) })
	sqlDB, err := db.Open(filepath.Join(b.TempDir(), "bench.db"))
	if err != nil {
		b.Fatal(err)
	}
	b.Cleanup(func() { sqlDB.Close() })
	root := db.Root{ID: "root", WorkspaceID: "ws", Path: path}
	if err := db.UpsertWorkspace(sqlDB, db.Workspace{ID: "ws", Name: "bench"}); err != nil {
		b.Fatal(err)
	}
	if err := db.UpsertRoot(sqlDB, root); err != nil {
		b.Fatal(err)
	}
	events := hub.New()
	if err := IndexRoot(sqlDB, events, root, nil); err != nil {
		b.Fatal(err)
	}
	edited := filepath.Join(path, "ambio_reindex_bench.ts")
	b.Cleanup(func() { os.Remove(edited) })
	save := func(b *testing.B, content string) {
		b.Helper()
		if err := os.WriteFile(edited, []byte(content), 0o644); err != nil {
			b.Fatal(err)
		}
		if err := ReindexFile(sqlDB, events, root, edited); err != nil {
			b.Fatal(err)
		}
	}
	b.Run("create", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			save(b, fmt.Sprintf("export function added%d() { return 1 }\n", i))
			b.StopTimer()
			if err := RemoveFile(sqlDB, events, root, edited); err != nil {
				b.Fatal(err)
			}
			b.StartTimer()
		}
	})
	b.Run("symbol", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			save(b, fmt.Sprintf("export function renamed%d() { return 1 }\n", i))
		}
	})
	b.Run("body", func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			save(b, fmt.Sprintf("export function same() { return %d }\n", i))
		}
	})
}
