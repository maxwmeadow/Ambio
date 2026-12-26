package api

import (
	"encoding/json"
	"net/http"
	"testing"
	"time"

	"ambio.local/archd/internal/runtime"
)

// Changing a value in the running program is asked like any other permission:
// it waits on the same desk, by the same id, and the answer settles it.
func TestInjectionIsAskedOnThePermissionDesk(t *testing.T) {
	server, mux, _ := inboxServer(t)
	request := func(once bool) runtime.Inject {
		inj := *server.runtime.RequestInject(&runtime.Inject{WorkspaceID: "ws", RelPath: "src/player.ts", Symbol: "move", ParamName: "speed", Value: json.RawMessage("12"), Once: once})
		server.askToInject(inj, "claude-code", "thread-1")
		return inj
	}
	status := func(id string) string {
		t.Helper()
		var snapshot struct {
			Injections []runtime.Inject `json:"injections"`
		}
		if err := json.Unmarshal(inboxHTTP(t, mux, "GET", "/api/runtime/snapshot?workspace=ws", nil).Body.Bytes(), &snapshot); err != nil {
			t.Fatal(err)
		}
		for _, inj := range snapshot.Injections {
			if inj.ID == id {
				return inj.Status
			}
		}
		return ""
	}
	settles := func(id, want string) {
		t.Helper()
		for attempt := 0; attempt < 200 && status(id) != want; attempt++ {
			time.Sleep(5 * time.Millisecond)
		}
		if got := status(id); got != want {
			t.Fatalf("injection is %q, want %q", got, want)
		}
	}
	decide := func(id, decision string) {
		t.Helper()
		if r := inboxHTTP(t, mux, "POST", "/api/agent/permission/decide", map[string]string{"workspaceId": "ws", "id": id, "decision": decision}); r.Code != http.StatusOK {
			t.Fatal(r.Code, r.Body.String())
		}
	}

	refused := request(true)
	asked := server.permissions.list("ws")
	if len(asked) != 1 || asked[0].ID != refused.ID || asked[0].ConversationID != "thread-1" || asked[0].HostID != "claude-code" ||
		asked[0].Title != "Run move with speed set to 12, the next time it is called" || asked[0].ExpiresAt == 0 {
		t.Fatalf("asked = %#v", asked)
	}
	decide(refused.ID, "deny")
	settles(refused.ID, "denied")

	// Allowed with nothing running: the injection says why it did not happen.
	allowed := request(false)
	decide(allowed.ID, "allow")
	settles(allowed.ID, "error")

	// The agent takes it back, and so does the question.
	withdrawn := request(true)
	if r := inboxHTTP(t, mux, "POST", "/api/runtime/inject/cancel", map[string]string{"workspaceId": "ws", "injectId": withdrawn.ID}); r.Code != http.StatusOK {
		t.Fatal(r.Code, r.Body.String())
	}
	if left := server.permissions.list("ws"); len(left) != 0 {
		t.Fatalf("still asking: %#v", left)
	}
	settles(withdrawn.ID, "removed")
}
