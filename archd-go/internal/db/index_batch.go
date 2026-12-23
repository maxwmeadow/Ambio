package db

import "database/sql"

// The batched writes an index makes. A commit costs far more than the rows in
// it, so storing a project file by file spent most of its time committing.

// IndexedFile is everything one parse stores about a file.
type IndexedFile struct {
	File File
	// ContentHash is left as it was when empty (the file could not be read).
	ContentHash string
	Symbols     []Symbol
	VarRefs     []VarRefRow
	Packages    []PackageUse
	EnvReads    []EnvRead
}

// StoreIndexedFiles stores files and what was parsed from them, all or none.
func StoreIndexedFiles(db *sql.DB, files []IndexedFile) error {
	return inTx(db, func(tx *sql.Tx) error {
		for _, f := range files {
			if err := UpsertFile(tx, f.File); err != nil {
				return err
			}
			if f.ContentHash != "" {
				if err := SetFileContentHash(tx, f.File.ID, f.ContentHash); err != nil {
					return err
				}
			}
			if err := replaceSymbols(tx, f.File.ID, f.Symbols); err != nil {
				return err
			}
			if err := replaceVarRefs(tx, f.File.ID, f.VarRefs); err != nil {
				return err
			}
			if err := replaceFileEvidence(tx, f.File.ID, f.Packages, f.EnvReads); err != nil {
				return err
			}
		}
		return nil
	})
}

// FileImports is every import the parser found in one file.
type FileImports struct {
	FileID  string
	Imports []Dependency
}

// ReplaceFileImports replaces the parser's imports from each file, all or none.
func ReplaceFileImports(db *sql.DB, files []FileImports) error {
	return inTx(db, func(tx *sql.Tx) error {
		for _, f := range files {
			if err := DeleteOutgoingDependenciesByFile(tx, f.FileID); err != nil {
				return err
			}
			for _, dependency := range f.Imports {
				if err := UpsertDependency(tx, dependency); err != nil {
					return err
				}
			}
		}
		return nil
	})
}

// FileCalls is every resolved call out of one file.
type FileCalls struct {
	FileID string
	Calls  []CallEdge
}

// ReplaceFileCalls replaces the calls out of each file, all or none.
func ReplaceFileCalls(db *sql.DB, files []FileCalls) error {
	return inTx(db, func(tx *sql.Tx) error {
		for _, f := range files {
			if err := replaceCallEdges(tx, f.FileID, f.Calls); err != nil {
				return err
			}
		}
		return nil
	})
}
