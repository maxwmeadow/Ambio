package db

import "database/sql"

// Reader allows related reads to share one transaction and snapshot.
type Reader interface {
	Query(string, ...any) (*sql.Rows, error)
	QueryRow(string, ...any) *sql.Row
}

// Writer is a database or a transaction: one statement can commit on its own
// or with others.
type Writer interface {
	Exec(string, ...any) (sql.Result, error)
	Prepare(string) (*sql.Stmt, error)
}

// readWriter is what a decision needs that may be part of a larger transaction.
type readWriter interface {
	Reader
	Writer
}

// inTx runs write in one transaction.
func inTx(db *sql.DB, write func(tx *sql.Tx) error) error {
	tx, err := db.Begin()
	if err != nil {
		return err
	}
	defer tx.Rollback() //nolint:errcheck // no-op after Commit
	if err := write(tx); err != nil {
		return err
	}
	return tx.Commit()
}
