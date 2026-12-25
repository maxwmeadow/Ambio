package api

import (
	"database/sql"
	"encoding/json"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
	"time"

	"ambio.local/archd/internal/db"
)

// Protecting maps. A map is weeks of curation - systems, placement, sheets,
// history - and it lives only in the data directory. So deleting one moves it
// to a trash the app can restore from, every open takes a daily backup, and a
// map can be exported to a file and imported on another machine.

const (
	trashDirName   = ".trash"
	backupDirName  = "backups"
	backupsKept    = 7
	backupInterval = 24 * time.Hour
	exportManifest = "ambio_export_manifest"
)

// trashWorkspace closes a workspace and moves its folder to data/.trash, where
// the app keeps it for 30 days. Returns the trash folder.
func (s *Server) trashWorkspace(workspaceID string) (string, error) {
	projectDir, err := s.workspaceDataPath(workspaceID)
	if err != nil {
		return "", err
	}
	s.markWorkspaceDeleted(workspaceID)
	s.closeDB(workspaceID)
	if _, err := os.Stat(projectDir); os.IsNotExist(err) {
		return "", nil
	}
	trashRoot := filepath.Join(s.dataDir, trashDirName)
	if err := os.MkdirAll(trashRoot, 0o700); err != nil {
		return "", err
	}
	target := filepath.Join(trashRoot, fmt.Sprintf("%s-%d", workspaceID, time.Now().UnixMilli()))
	if err := os.Rename(projectDir, target); err != nil {
		return "", fmt.Errorf("move workspace to trash: %w", err)
	}
	return target, nil
}

// ─── Damage ─────────────────────────────────────────────────────────────────

// damagedMapInfo tells the app a map cannot be used and what it can be
// restored from, newest backup first.
type damagedMapInfo struct {
	WorkspaceID string       `json:"workspaceId"`
	Detail      string       `json:"detail"`
	Backups     []backupInfo `json:"backups"`
}

// mapIntegrityProblem runs SQLite's quick check and returns what it found, or
// "" for a healthy map. Quick, because it runs on every open.
func mapIntegrityProblem(sqlDB *sql.DB) string {
	rows, err := sqlDB.Query(`PRAGMA quick_check(5)`)
	if err != nil {
		return err.Error()
	}
	defer rows.Close()
	problems := []string{}
	for rows.Next() {
		var line string
		if err := rows.Scan(&line); err != nil {
			return err.Error()
		}
		if line != "ok" {
			problems = append(problems, line)
		}
	}
	if err := rows.Err(); err != nil {
		return err.Error()
	}
	return strings.Join(problems, "; ")
}

// damagedMap describes a map that failed its check or failed to open with
// SQLite's corruption errors. It returns nil when an open failed for another
// reason (a newer schema, no map file yet), which is reported as it is.
func (s *Server) damagedMap(workspaceID, detail string, checked bool) *damagedMapInfo {
	projectDir, err := s.workspaceDataPath(workspaceID)
	if err != nil {
		return nil
	}
	if _, err := os.Stat(filepath.Join(projectDir, "ambio.db")); err != nil {
		return nil
	}
	lower := strings.ToLower(detail)
	if !checked && !strings.Contains(lower, "malformed") && !strings.Contains(lower, "not a database") &&
		!strings.Contains(lower, "corrupt") {
		return nil
	}
	log.Printf("[api] workspace %s map is damaged: %s", workspaceID, detail)
	return &damagedMapInfo{WorkspaceID: workspaceID, Detail: detail, Backups: listBackups(projectDir)}
}

func jsonDamaged(w http.ResponseWriter, damaged *damagedMapInfo) {
	w.Header().Set("Content-Type", "application/json")
	w.WriteHeader(http.StatusConflict)
	_ = json.NewEncoder(w).Encode(map[string]any{
		"error":   "This map is damaged and cannot be opened as it is.",
		"damaged": damaged,
	})
}

// ─── Backups ────────────────────────────────────────────────────────────────

type backupInfo struct {
	Name      string `json:"name"`
	CreatedAt int64  `json:"createdAt"`
	Bytes     int64  `json:"bytes"`
}

func listBackups(projectDir string) []backupInfo {
	entries, err := os.ReadDir(filepath.Join(projectDir, backupDirName))
	if err != nil {
		return []backupInfo{}
	}
	backups := []backupInfo{}
	for _, entry := range entries {
		if entry.IsDir() || !strings.HasSuffix(entry.Name(), ".db") {
			continue
		}
		info, err := entry.Info()
		if err != nil {
			continue
		}
		backups = append(backups, backupInfo{Name: entry.Name(), CreatedAt: info.ModTime().UnixMilli(), Bytes: info.Size()})
	}
	sort.Slice(backups, func(i, j int) bool { return backups[i].CreatedAt > backups[j].CreatedAt })
	return backups
}

// snapshotDatabase writes a consistent copy of a live database. VACUUM INTO
// works under WAL and concurrent readers, and produces a compact file.
func snapshotDatabase(sqlDB *sql.DB, target string) error {
	if err := os.MkdirAll(filepath.Dir(target), 0o700); err != nil {
		return err
	}
	_ = os.Remove(target)
	_, err := sqlDB.Exec(`VACUUM INTO ?`, target)
	return err
}

// backupIfDue takes today's backup of a workspace and trims old ones. Called
// when a project opens, so a project in use is never more than a day behind.
func backupIfDue(sqlDB *sql.DB, projectDir string, now time.Time) (bool, error) {
	backups := listBackups(projectDir)
	if len(backups) > 0 && now.Sub(time.UnixMilli(backups[0].CreatedAt)) < backupInterval {
		return false, nil
	}
	name := fmt.Sprintf("ambio-%s.db", now.Format("20060102-150405"))
	if err := snapshotDatabase(sqlDB, filepath.Join(projectDir, backupDirName, name)); err != nil {
		return false, err
	}
	for index, backup := range listBackups(projectDir) {
		if index >= backupsKept {
			_ = os.Remove(filepath.Join(projectDir, backupDirName, backup.Name))
		}
	}
	return true, nil
}

func (s *Server) handleWorkspaceBackups(w http.ResponseWriter, r *http.Request) {
	workspaceID := r.URL.Query().Get("workspace")
	projectDir, err := s.workspaceDataPath(workspaceID)
	if err != nil || !validWorkspaceID(workspaceID) {
		jsonError(w, "workspace is required", http.StatusBadRequest)
		return
	}
	jsonOK(w, listBackups(projectDir))
}

type restoreBackupReq struct {
	WorkspaceID string `json:"workspaceId"`
	Name        string `json:"name"`
}

// handleWorkspaceRestoreBackup replaces a workspace's database with one of its
// backups. The current database is backed up first, so a restore can itself
// be undone. The app reopens the project afterwards.
func (s *Server) handleWorkspaceRestoreBackup(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var req restoreBackupReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || !validWorkspaceID(req.WorkspaceID) ||
		req.Name == "" || req.Name != filepath.Base(req.Name) || !strings.HasSuffix(req.Name, ".db") {
		jsonError(w, "workspaceId and a backup name are required", http.StatusBadRequest)
		return
	}
	projectDir, err := s.workspaceDataPath(req.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	source := filepath.Join(projectDir, backupDirName, req.Name)
	if _, err := os.Stat(source); err != nil {
		jsonError(w, "backup not found", http.StatusNotFound)
		return
	}
	live := filepath.Join(projectDir, "ambio.db")
	stamp := time.Now().Format("20060102-150405")
	safety := filepath.Join(projectDir, backupDirName, fmt.Sprintf("before-restore-%s.db", stamp))
	sqlDB, openErr := s.dbFor(req.WorkspaceID)
	if openErr == nil && mapIntegrityProblem(sqlDB) == "" {
		if err := snapshotDatabase(sqlDB, safety); err != nil {
			jsonError(w, fmt.Sprintf("could not back up the current map first: %v", err), http.StatusInternalServerError)
			return
		}
	} else if _, err := os.Stat(live); err == nil {
		// A damaged map cannot be snapshotted; keep the file itself aside,
		// outside the backup list so it is never offered as a restore point.
		s.closeDB(req.WorkspaceID)
		if err := copyFile(live, filepath.Join(projectDir, fmt.Sprintf("damaged-%s.db.bak", stamp))); err != nil {
			jsonError(w, fmt.Sprintf("could not keep the damaged map aside: %v", err), http.StatusInternalServerError)
			return
		}
	}
	s.closeDB(req.WorkspaceID)
	for _, suffix := range []string{"-wal", "-shm"} {
		_ = os.Remove(live + suffix)
	}
	if err := copyFile(source, live); err != nil {
		jsonError(w, fmt.Sprintf("restore backup: %v", err), http.StatusInternalServerError)
		return
	}
	log.Printf("[api] workspace %s restored from %s", req.WorkspaceID, req.Name)
	jsonOK(w, map[string]any{"restored": req.Name})
}

func copyFile(source, target string) error {
	in, err := os.Open(source)
	if err != nil {
		return err
	}
	defer in.Close()
	temp := target + ".restoring"
	out, err := os.OpenFile(temp, os.O_CREATE|os.O_WRONLY|os.O_TRUNC, 0o600)
	if err != nil {
		return err
	}
	if _, err := io.Copy(out, in); err != nil {
		out.Close()
		return err
	}
	if err := out.Close(); err != nil {
		return err
	}
	return os.Rename(temp, target)
}

// ─── Export and import ──────────────────────────────────────────────────────

type exportReq struct {
	WorkspaceID string            `json:"workspaceId"`
	Path        string            `json:"path"`
	Manifest    map[string]string `json:"manifest"`
}

// handleWorkspaceExport writes a map to a single file: a consistent snapshot
// of the workspace database plus a manifest table naming the project, its
// original folder and exclusions, so it can be reattached elsewhere.
func (s *Server) handleWorkspaceExport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var req exportReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || !validWorkspaceID(req.WorkspaceID) || !filepath.IsAbs(req.Path) {
		jsonError(w, "workspaceId and an absolute path are required", http.StatusBadRequest)
		return
	}
	sqlDB, err := s.dbFor(req.WorkspaceID)
	if err != nil {
		jsonError(w, err.Error(), http.StatusNotFound)
		return
	}
	if err := snapshotDatabase(sqlDB, req.Path); err != nil {
		jsonError(w, fmt.Sprintf("export: %v", err), http.StatusInternalServerError)
		return
	}
	exported, err := sql.Open("sqlite3", req.Path)
	if err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	defer exported.Close()
	if err := db.ForgetLocalCheckouts(exported); err != nil {
		jsonError(w, fmt.Sprintf("export: %v", err), http.StatusInternalServerError)
		return
	}
	manifest := map[string]string{}
	for key, value := range req.Manifest {
		manifest[key] = value
	}
	manifest["workspaceId"] = req.WorkspaceID
	manifest["exportedAt"] = fmt.Sprint(time.Now().UnixMilli())
	manifest["schemaVersion"] = fmt.Sprint(db.SchemaVersion)
	if _, err := exported.Exec(`CREATE TABLE ` + exportManifest + ` (key TEXT PRIMARY KEY, value TEXT NOT NULL)`); err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	for key, value := range manifest {
		if _, err := exported.Exec(`INSERT INTO `+exportManifest+` (key, value) VALUES (?, ?)`, key, value); err != nil {
			jsonError(w, err.Error(), http.StatusInternalServerError)
			return
		}
	}
	jsonOK(w, map[string]any{"exported": req.Path})
}

type importReq struct {
	Path    string `json:"path"`
	Replace bool   `json:"replace"`
}

func readExportManifest(path string) (map[string]string, int, error) {
	file, err := sql.Open("sqlite3", "file:"+filepath.ToSlash(path)+"?mode=ro")
	if err != nil {
		return nil, 0, err
	}
	defer file.Close()
	var version int
	if err := file.QueryRow(`PRAGMA user_version`).Scan(&version); err != nil {
		return nil, 0, fmt.Errorf("not an Ambio map file")
	}
	rows, err := file.Query(`SELECT key, value FROM ` + exportManifest)
	if err != nil {
		return nil, 0, fmt.Errorf("not an Ambio map file")
	}
	defer rows.Close()
	manifest := map[string]string{}
	for rows.Next() {
		var key, value string
		if err := rows.Scan(&key, &value); err != nil {
			return nil, 0, err
		}
		manifest[key] = value
	}
	return manifest, version, rows.Err()
}

// settleImportedMap makes an exported file a live map. The manifest describes
// the file, so it does not belong inside; and a file written before exports
// left out the checkouts they came from still names them.
func settleImportedMap(path string) error {
	imported, err := sql.Open("sqlite3", path)
	if err != nil {
		return err
	}
	defer imported.Close()
	if _, err := imported.Exec(`DROP TABLE IF EXISTS ` + exportManifest); err != nil {
		return err
	}
	return db.ForgetLocalCheckouts(imported)
}

// handleWorkspaceImport installs an exported map under its own workspace id.
// It refuses maps from a newer Ambio, and an id that already exists unless
// the caller chose to replace it (the existing map goes to the trash).
func (s *Server) handleWorkspaceImport(w http.ResponseWriter, r *http.Request) {
	if r.Method != http.MethodPost {
		http.NotFound(w, r)
		return
	}
	var req importReq
	if err := json.NewDecoder(r.Body).Decode(&req); err != nil || !filepath.IsAbs(req.Path) {
		jsonError(w, "an absolute path is required", http.StatusBadRequest)
		return
	}
	manifest, version, err := readExportManifest(req.Path)
	if err != nil {
		jsonError(w, err.Error(), http.StatusBadRequest)
		return
	}
	if version > db.SchemaVersion {
		jsonError(w, db.ErrNewerSchema.Error(), http.StatusConflict)
		return
	}
	workspaceID := manifest["workspaceId"]
	projectDir, err := s.workspaceDataPath(workspaceID)
	if err != nil || !validWorkspaceID(workspaceID) {
		jsonError(w, "the map file has no valid project id", http.StatusBadRequest)
		return
	}
	replacedTrashPath := ""
	if _, err := os.Stat(filepath.Join(projectDir, "ambio.db")); err == nil {
		if !req.Replace {
			w.Header().Set("Content-Type", "application/json")
			w.WriteHeader(http.StatusConflict)
			_ = json.NewEncoder(w).Encode(map[string]any{"error": "exists", "manifest": manifest})
			return
		}
		trashed, err := s.trashWorkspace(workspaceID)
		if err != nil {
			jsonError(w, err.Error(), http.StatusInternalServerError)
			return
		}
		replacedTrashPath = trashed
	}
	if err := os.MkdirAll(projectDir, 0o700); err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	live := filepath.Join(projectDir, "ambio.db")
	if err := copyFile(req.Path, live); err != nil {
		jsonError(w, err.Error(), http.StatusInternalServerError)
		return
	}
	if err := settleImportedMap(live); err != nil {
		jsonError(w, fmt.Sprintf("import: %v", err), http.StatusInternalServerError)
		return
	}
	s.reviveWorkspace(workspaceID)
	log.Printf("[api] imported workspace %s from %s", workspaceID, req.Path)
	jsonOK(w, map[string]any{"manifest": manifest, "replacedTrashPath": replacedTrashPath})
}
