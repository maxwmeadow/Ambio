package api

import (
	"fmt"
	"log"
	"time"

	"ambio.local/archd/internal/runtime"
)

// An agent that wants to change a value in the running program asks like it
// asks for anything else: one request on the permission desk, answered in the
// conversation, on the agent's cursor, in a notice or on a paired phone. The
// request carries the injection's own id.

// maxShownValue keeps a large injected value from filling the question.
const maxShownValue = 60

func (s *Server) askToInject(inj runtime.Inject, hostID, threadID string) {
	if hostID == "" {
		hostID = "unknown"
	}
	value := []rune(string(inj.Value))
	shown := string(value)
	if len(value) > maxShownValue {
		shown = string(value[:maxShownValue]) + "…"
	}
	when := "the next time it is called"
	if !inj.Once {
		when = "every time it is called"
	}
	now := time.Now()
	entry := &pendingPermission{
		request: AgentPermissionRequest{
			ID: inj.ID, WorkspaceID: inj.WorkspaceID, ConversationID: threadID, HostID: hostID, Kind: "inject",
			Title:   fmt.Sprintf("Run %s with %s set to %s, %s", inj.Symbol, inj.ParamName, shown, when),
			Detail:  fmt.Sprintf("%s(%s = %s) in %s", inj.Symbol, inj.ParamName, inj.Value, inj.RelPath),
			AskedAt: now.UnixMilli(), ExpiresAt: now.Add(runtime.ConfirmTimeout).UnixMilli(),
		},
		answer: make(chan permissionAnswer, 1),
	}
	if !s.permissions.add(entry) {
		return
	}
	s.broadcastPatch("agent:permission", entry.request, inj.WorkspaceID)
	go func() {
		timer := time.NewTimer(runtime.ConfirmTimeout)
		defer timer.Stop()
		select {
		case got := <-entry.answer:
			if got.cancelled {
				return
			}
			if _, err := s.runtime.ConfirmInject(inj.WorkspaceID, inj.ID, got.decision == "allow"); err != nil {
				// The injection now carries this error, which the agent reads.
				log.Printf("[api] inject %s: %v", inj.ID, err)
			}
		case <-timer.C:
			// The runtime expires the injection itself at the same moment.
			s.endInjectRequest(inj.WorkspaceID, inj.ID, "expired")
		}
	}()
}

// withdrawInject takes back the question of an injection its agent cancelled.
func (s *Server) withdrawInject(workspaceID, id string) {
	if entry := s.endInjectRequest(workspaceID, id, "cancelled"); entry != nil {
		entry.answer <- permissionAnswer{decision: "deny", cancelled: true}
	}
}

func (s *Server) endInjectRequest(workspaceID, id, decision string) *pendingPermission {
	entry := s.permissions.take(workspaceID, id)
	if entry == nil {
		return nil
	}
	s.permissions.resolve(entry.request, decision, "")
	s.broadcastPatch("agent:permission-resolved", map[string]any{"workspaceId": workspaceID, "id": id, "decision": decision}, workspaceID)
	return entry
}
