// Package activity tracks recent agent signals for attributing file changes.
package activity

import (
	"sync"
	"time"
)

// agentWindowMs - an edit within this long after agent MCP activity is
// attributed to the agent.
const agentWindowMs = 90 * 1000

var (
	agentMu   sync.Mutex
	agentSeen = map[string]int64{} // workspaceID → last agent MCP activity (ms)
)

// MarkAgent records that an agent performed MCP activity in the workspace.
// Called by the /api/agent/activity handler (the MCP server posts there on
// every tool call).
func MarkAgent(workspaceID string) {
	agentMu.Lock()
	agentSeen[workspaceID] = time.Now().UnixMilli()
	agentMu.Unlock()
}

// ActorGit attributes a change Git made to the working tree: a pull, merge,
// reset or rebase (indexer/checkout.go).
const ActorGit = "git"

// ActorFor attributes an edit happening now: 'agent' if agent MCP activity
// was seen recently in the workspace, else 'human'.
func ActorFor(workspaceID string) string {
	agentMu.Lock()
	last := agentSeen[workspaceID]
	agentMu.Unlock()
	if last > 0 && time.Now().UnixMilli()-last <= agentWindowMs {
		return "agent"
	}
	return "human"
}
