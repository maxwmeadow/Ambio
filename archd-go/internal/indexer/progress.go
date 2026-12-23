package indexer

import (
	"sync"
	"time"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/hub"
	"ambio.local/archd/internal/parser"
)

// The phases of a full index, in order, as the app names them.
const (
	PhaseFinding = "finding" // walking folders; the total is not known yet
	PhaseReading = "reading" // parsing and storing files
	PhaseLinking = "linking" // resolving imports and calls between them
)

// progressInterval is how often a phase's count is broadcast: often enough to
// look continuous, whatever the size of the project.
const progressInterval = 100 * time.Millisecond

// indexProgress reports a full index as it runs, from any goroutine.
type indexProgress struct {
	hub       *hub.Hub
	workspace string

	mu    sync.Mutex
	phase string
	count int
	sent  time.Time
}

func newIndexProgress(h *hub.Hub, workspace string) *indexProgress {
	return &indexProgress{hub: h, workspace: workspace}
}

// report broadcasts a phase's count: each phase's start, its last file, and
// in between no more often than progressInterval. Counts never go back.
func (p *indexProgress) report(phase string, count, total int) {
	p.mu.Lock()
	defer p.mu.Unlock()
	started := phase != p.phase
	if !started && (count <= p.count || (count != total && time.Since(p.sent) < progressInterval)) {
		return
	}
	p.phase, p.count, p.sent = phase, count, time.Now()
	p.hub.BroadcastIndexingProgress(phase, count, total, p.workspace)
}

// storeBatch is how many files' rows share a commit.
const storeBatch = 64

// indexedParse is a parsed file on its way to the database.
type indexedParse struct {
	absPath string
	result  *parser.Result
	record  db.IndexedFile
}

// storeInBatches stores items many to a commit. When a batch is refused its
// items are stored one by one, so a bad one costs only itself.
func storeInBatches[T any](items []T, store func([]T) error, failed func(T, error)) {
	for start := 0; start < len(items); start += storeBatch {
		batch := items[start:min(start+storeBatch, len(items))]
		if store(batch) == nil {
			continue
		}
		for i := range batch {
			if err := store(batch[i : i+1]); err != nil {
				failed(batch[i], err)
			}
		}
	}
}
