package gitworktree

import (
	"strings"
	"sync"
	"time"
)

// Answers about history between two full commit IDs do not change, and each
// one otherwise costs a Git process (40-80 ms on Windows). Ambio asks the same
// ones every few seconds while it watches a project's branches, so they are
// kept here. Failures are never kept, and an answer is asked again after
// historyKeep: deepening a shallow clone can move a merge base.
const (
	historyKeep  = 15 * time.Minute
	historyLimit = 4096
)

type historyAnswer struct {
	value any
	until time.Time
}

type historyMemo struct {
	mu      sync.Mutex
	answers map[string]historyAnswer
	order   []string
}

var history = historyMemo{answers: map[string]historyAnswer{}}

func (m *historyMemo) get(key string) (any, bool) {
	m.mu.Lock()
	defer m.mu.Unlock()
	answer, ok := m.answers[key]
	if !ok || time.Now().After(answer.until) {
		return nil, false
	}
	return answer.value, true
}

func (m *historyMemo) put(key string, value any) {
	m.mu.Lock()
	defer m.mu.Unlock()
	if _, known := m.answers[key]; !known {
		m.order = append(m.order, key)
		if len(m.order) > historyLimit {
			delete(m.answers, m.order[0])
			m.order = m.order[1:]
		}
	}
	m.answers[key] = historyAnswer{value: value, until: time.Now().Add(historyKeep)}
}

// remembered answers a question about commits from memory when every commit is
// a full ID. A branch or tag name can move, so those always ask Git. Callers
// share the kept value and must not change it.
func remembered[T any](question, path string, commits []string, ask func() (T, error)) (T, error) {
	for _, commit := range commits {
		if !isObjectName(commit) {
			return ask()
		}
	}
	key := question + "\x00" + path + "\x00" + strings.Join(commits, "\x00")
	if kept, ok := history.get(key); ok {
		return kept.(T), nil
	}
	value, err := ask()
	if err == nil {
		history.put(key, value)
	}
	return value, err
}
