package db

import (
	"fmt"
	"testing"
)

func TestInboxConversationsKnowEveryConversationWhateverIsLoaded(t *testing.T) {
	d, first := inboxFixture(t)
	if _, err := d.Exec(`DELETE FROM canvas_outbox WHERE id=?`, first.ID); err != nil {
		t.Fatal(err)
	}
	add := func(id, thread, note, status string, at int) {
		t.Helper()
		if _, err := d.Exec(`INSERT INTO canvas_outbox(id,workspace_id,thread_id,note,selection,status,created_at,target_host) VALUES(?,'ws',?,?,'[]',?,?,'codex')`, id, thread, note, status, at); err != nil {
			t.Fatal(err)
		}
	}
	add("quiet", "", "An old question", "answered", 1)
	add("busy-0", "busy", "Start here", "answered", 2)
	for i := 1; i <= 120; i++ {
		add(fmt.Sprintf("busy-%d", i), "busy", "More", "answered", 10+i)
	}
	add("busy-cancelled", "busy", "Never mind", "cancelled", 500)
	add("held", "held", "Working on it", "delivered", 600)
	add("mapped", "mapped", "Map this", "answered", 700)
	for _, q := range []string{
		`INSERT INTO canvas_replies(message_id,body,agent,token,created_at) VALUES('busy-3','Done','claude-code','t',900)`,
		`INSERT INTO canvas_claims(message_id,owner,agent,token,expires_at) VALUES('held','o','cursor','t',2000)`,
	} {
		if _, err := d.Exec(q); err != nil {
			t.Fatal(err)
		}
	}
	if _, err := d.Exec(`PRAGMA foreign_keys=OFF; INSERT INTO mapping_attempts(id,workspace_id,root_id,message_id,token_hash,started_at) VALUES('attempt','ws','root','mapped','h',1); PRAGMA foreign_keys=ON`); err != nil {
		t.Fatal(err)
	}
	list, err := InboxConversations(d, "ws", 1000)
	if err != nil {
		t.Fatal(err)
	}
	want := []InboxConversationSummary{
		{ID: "held", Note: "Working on it", Turns: 1, StartedAt: 600, LastAt: 600, LastID: "held", Status: "delivered", LeaseExpiresAt: 2000, Agent: "cursor"},
		{ID: "busy", Note: "Start here", Turns: 122, StartedAt: 2, LastAt: 500, LastID: "busy-cancelled", RepliedAt: 900, Status: "answered", Agent: "codex"},
		{ID: "quiet", Note: "An old question", Turns: 1, StartedAt: 1, LastAt: 1, LastID: "quiet", Status: "answered", Agent: "codex"},
	}
	if len(list) != len(want) {
		t.Fatalf("got %d conversations: %+v", len(list), list)
	}
	for i := range want {
		if list[i] != want[i] {
			t.Errorf("conversation %d:\n got %+v\nwant %+v", i, list[i], want[i])
		}
	}
	// A claim that ran out leaves the request waiting again.
	if list, err = InboxConversations(d, "ws", 3000); err != nil || list[0].Status != "queued" || list[0].LeaseExpiresAt != 0 {
		t.Fatalf("an expired claim still holds: %+v %v", list[0], err)
	}
	if other, err := InboxConversations(d, "other", 1000); err != nil || len(other) != 0 {
		t.Fatalf("another project's conversations leaked: %+v %v", other, err)
	}
}
