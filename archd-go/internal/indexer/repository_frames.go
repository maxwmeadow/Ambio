package indexer

import (
	"crypto/sha256"
	"database/sql"
	"encoding/hex"
	"strings"

	"ambio.local/archd/internal/db"
)

// RepositorySystemKind marks a frame for a discovered Git repository.
const RepositorySystemKind = "repository"

// repositoryOf is the repository folder (from repositories) holding relPath,
// the deepest one when they nest, or "" when no repository holds it.
func repositoryOf(relPath string, repositories []string) string {
	best := ""
	for _, folder := range repositories {
		if strings.HasPrefix(relPath, folder+"/") && len(folder) > len(best) {
			best = folder
		}
	}
	return best
}

// RepositoryFrameID keeps the original ID format so upgrades retain layout and links.
func RepositoryFrameID(workspaceID, folder string) string {
	canonical := strings.ToLower(strings.TrimSpace("repository:" + folder))
	sum := sha256.Sum256([]byte(workspaceID + "\x00root\x00" + canonical))
	return "cluster_" + hex.EncodeToString(sum[:12])
}

// SyncRepositoryFrames records Git boundaries without assigning source files.
func SyncRepositoryFrames(sqlDB *sql.DB, workspaceID string, repositories []string) (bool, error) {
	frames := make([]db.System, 0, len(repositories))
	for _, folder := range repositories {
		description := "The " + folder + " repository"
		frames = append(frames, db.System{
			ID: RepositoryFrameID(workspaceID, folder), Name: folder, Description: &description,
		})
	}
	return db.SyncRepositoryFrames(sqlDB, workspaceID, frames)
}
