package db

import (
	"path/filepath"
	"strings"
)

// Ignores reports whether the user left a path (relative to the root, a file
// or a folder) out of this project, on its own or with a folder above it.
// Everything that walks a project asks this: what is left out is never read,
// whether for the map or for what the project runs on.
func (root Root) Ignores(relPath string) bool {
	absPath := strings.ToLower(filepath.Join(root.Path, filepath.FromSlash(relPath)))
	for _, ignored := range root.IgnoredPaths {
		native := filepath.FromSlash(ignored)
		native = strings.TrimSuffix(native, string(filepath.Separator)+"**")
		native = strings.TrimSuffix(native, "/**")
		dir := strings.ToLower(filepath.Clean(native))
		if dir != "" && dir != "." && (absPath == dir || strings.HasPrefix(absPath, dir+string(filepath.Separator))) {
			return true
		}
	}
	return false
}
