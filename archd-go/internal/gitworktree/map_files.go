package gitworktree

import (
	"fmt"
	"os"
	"path/filepath"
	"strings"
)

// WorkingBlobs computes the IDs Git would store on add, including the
// checkout's line-ending rules. One hash-object call covers the batch.
// Missing paths and symlinks stay unverified.
func WorkingBlobs(folder string, paths []string) (map[string]string, error) {
	var files []string
	for _, path := range paths {
		if !filepath.IsLocal(path) {
			return nil, fmt.Errorf("invalid map path %q", path)
		}
		info, err := os.Lstat(filepath.Join(folder, filepath.FromSlash(path)))
		if err != nil || !info.Mode().IsRegular() {
			continue
		}
		files = append(files, path)
	}
	if len(files) == 0 {
		return nil, nil
	}
	// --stdin-paths reads C-quoted paths from the repository root even
	// when Git was started in a package subdirectory.
	checkout, err := Locate(folder)
	if err != nil {
		return nil, err
	}
	var input strings.Builder
	escape := strings.NewReplacer("\\", "\\\\", "\"", "\\\"", "\n", "\\n", "\r", "\\r")
	for _, path := range files {
		input.WriteString("\"" + escape.Replace(checkout.Prefix+path) + "\"\n")
	}
	out, err := gitInput(checkout.TopLevel, []byte(input.String()), "hash-object", "--stdin-paths")
	if err != nil {
		return nil, err
	}
	ids := strings.Fields(string(out))
	if len(ids) != len(files) {
		return nil, fmt.Errorf("Git did not identify every working file")
	}
	blobs := make(map[string]string, len(files))
	for i, id := range ids {
		if !isObjectName(id) {
			return nil, fmt.Errorf("invalid Git object for %s", files[i])
		}
		blobs[files[i]] = id
	}
	return blobs, nil
}
