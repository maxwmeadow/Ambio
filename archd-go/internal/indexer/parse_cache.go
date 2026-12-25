package indexer

import (
	"os"
	"strings"
	"sync"
	"time"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/parser"
)

// parseCache keeps what the project graph needs from each file's last parse:
// its imports and calls. Adding a file or a symbol can change how any other
// file's imports and calls resolve, so the graph is resolved again, but what
// the other files say has not changed and they are not parsed again.
var parseCache = struct {
	sync.Mutex
	roots map[string]map[string]cachedParse
}{roots: map[string]map[string]cachedParse{}}

type cachedParse struct {
	size   int64
	mod    time.Time
	result *parser.Result
}

// racyWindow is how old a file's last write must be before its parse is
// kept. A write in the same tick of the file system's clock as the one that
// was parsed leaves the same size and time, and would go unseen.
const racyWindow = 2 * time.Second

// cachedParses fills parsed with the kept parses of files it does not have
// and that are unchanged on disk.
func cachedParses(rootID string, files []db.File, parsed map[string]*parser.Result) {
	parseCache.Lock()
	kept := parseCache.roots[rootID]
	parseCache.Unlock()
	for _, file := range files {
		entry, ok := kept[file.Path]
		if !ok || parsed[file.Path] != nil {
			continue
		}
		if info, err := os.Stat(file.Path); err == nil && info.Size() == entry.size && info.ModTime().Equal(entry.mod) {
			parsed[file.Path] = entry.result
		}
	}
}

// keepParses replaces a root's kept parses with those of files. Each was
// parsed after since, so a file written later than that may hold something
// else by now and is parsed again next time.
func keepParses(rootID string, files []db.File, parsed map[string]*parser.Result, since time.Time) {
	kept := make(map[string]cachedParse, len(files))
	for _, file := range files {
		result := parsed[file.Path]
		if result == nil {
			continue
		}
		info, err := os.Stat(file.Path)
		if err != nil || !info.ModTime().Before(since.Add(-racyWindow)) {
			continue
		}
		slim := &parser.Result{Language: result.Language, Imports: result.Imports, Calls: result.Calls}
		// C# files link by the types they declare (csharp_links.go).
		if strings.HasSuffix(strings.ToLower(file.RelPath), ".cs") {
			slim.Symbols = result.Symbols
		}
		kept[file.Path] = cachedParse{size: info.Size(), mod: info.ModTime(), result: slim}
	}
	parseCache.Lock()
	parseCache.roots[rootID] = kept
	parseCache.Unlock()
}

func forgetParses(rootID string) {
	parseCache.Lock()
	delete(parseCache.roots, rootID)
	parseCache.Unlock()
}
