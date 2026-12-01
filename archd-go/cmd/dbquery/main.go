// dbquery inspects the systems and indexed files in a local map.
package main

import (
	"database/sql"
	"flag"
	"fmt"
	"os"
	"strings"

	_ "github.com/mattn/go-sqlite3"
)

func main() {
	dbPath := flag.String("db", "", "path to ambio.db")
	flag.Parse()
	if *dbPath == "" {
		fmt.Fprintln(os.Stderr, "usage: dbquery -db <path>")
		os.Exit(1)
	}
	if err := printMap(*dbPath); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}

func printMap(path string) error {
	database, err := sql.Open("sqlite3", path+"?mode=ro")
	if err != nil {
		return err
	}
	defer database.Close()

	var files, unassigned int
	if err := database.QueryRow(`SELECT COUNT(*), COUNT(*) - COUNT(system_id) FROM files`).Scan(&files, &unassigned); err != nil {
		return err
	}
	fmt.Printf("Indexed files: %d total, %d without an assignment\n", files, unassigned)

	rows, err := database.Query(`
		WITH RECURSIVE tree(id, name, source, depth, sort_path) AS (
		  SELECT id, name, source, 0, name FROM systems
		  WHERE parent_id IS NULL AND source NOT IN ('cluster','directory')
		  UNION ALL
		  SELECT s.id, s.name, s.source, tree.depth+1, tree.sort_path || '/' || s.name
		  FROM systems s JOIN tree ON s.parent_id=tree.id WHERE s.source NOT IN ('cluster','directory')
		)
		SELECT name, source, depth, (SELECT COUNT(*) FROM files WHERE system_id=tree.id)
		FROM tree ORDER BY sort_path, id`)
	if err != nil {
		return err
	}
	defer rows.Close()
	for rows.Next() {
		var name, source string
		var depth, directFiles int
		if err := rows.Scan(&name, &source, &depth, &directFiles); err != nil {
			return err
		}
		fmt.Printf("%s%s (%s, %d direct files)\n", strings.Repeat("  ", depth), name, source, directFiles)
	}
	return rows.Err()
}
