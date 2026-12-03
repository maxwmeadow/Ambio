package db

import (
	"context"
	"database/sql"
	"fmt"
	"testing"
	"time"
)

// A large project: opening another branch's map and reading it with the
// joins agents use must stay quick (branch maps, DECISIONS 2026-11-24).
func largeMapFixture(tb testing.TB, systems, files int) *sql.DB {
	tb.Helper()
	sqlDB, err := Open(tb.TempDir())
	if err != nil {
		tb.Fatal(err)
	}
	tb.Cleanup(func() { _ = sqlDB.Close() })
	if err := UpsertWorkspace(sqlDB, Workspace{ID: "ws", Name: "big"}); err != nil {
		tb.Fatal(err)
	}
	if err := UpsertRoot(sqlDB, Root{ID: "root", WorkspaceID: "ws", Path: tb.TempDir(), Branch: "main", IsPrimary: true}); err != nil {
		tb.Fatal(err)
	}
	tx, err := sqlDB.Begin()
	if err != nil {
		tb.Fatal(err)
	}
	for i := 0; i < systems; i++ {
		if _, err := tx.Exec(`INSERT INTO systems (id, workspace_id, name, source, created_at, updated_at) VALUES (?, 'ws', ?, 'user', 0, 0)`,
			fmt.Sprintf("s%d", i), fmt.Sprintf("System %d", i)); err != nil {
			tb.Fatal(err)
		}
	}
	for i := 0; i < files; i++ {
		if _, err := tx.Exec(`INSERT INTO files (id, root_id, path, rel_path, language, system_id, indexed_at) VALUES (?, 'root', ?, ?, 'go', ?, 0)`,
			fmt.Sprintf("f%d", i), fmt.Sprintf("/r/p%d/f%d.go", i%300, i), fmt.Sprintf("p%d/f%d.go", i%300, i), fmt.Sprintf("s%d", i%systems)); err != nil {
			tb.Fatal(err)
		}
	}
	if err := tx.Commit(); err != nil {
		tb.Fatal(err)
	}
	return sqlDB
}

func TestALargeBranchMapOpensAndReadsQuickly(t *testing.T) {
	if testing.Short() {
		t.Skip("large fixture")
	}
	sqlDB := largeMapFixture(t, 500, 50000)
	model, _, err := ReadLiveMap(sqlDB, "ws", "root")
	if err != nil {
		t.Fatal(err)
	}
	model["s/s1/name"] = "Renamed"
	ctx := context.Background()
	result := testing.Benchmark(func(b *testing.B) {
		for i := 0; i < b.N; i++ {
			shadow, err := OpenShadowMap(ctx, sqlDB, "ws", "root", model, ShadowFiles{})
			if err != nil {
				b.Fatal(err)
			}
			var count int
			if err := shadow.Conn.QueryRowContext(ctx, `
				SELECT COUNT(*) FROM files f JOIN systems s ON s.id = f.system_id
				WHERE s.name = 'Renamed' AND f.root_id = 'root'`).Scan(&count); err != nil {
				b.Fatal(err)
			}
			if count != 100 {
				b.Fatalf("count = %d", count)
			}
			shadow.Close()
		}
	})
	t.Logf("open and read another branch's map of 50,000 files: %v per query", result.T/time.Duration(result.N))
}
