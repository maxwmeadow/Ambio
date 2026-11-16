package api

import (
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/registry"
)

// The setup conversation the profile exists for: an agent plans a host before
// it exists, the person corrects one thing, and neither loses the other's
// words when detection runs again.
func TestAHostProfileIsFilledByAnAgentAndCorrectedByAPerson(t *testing.T) {
	server := infraServer(t)
	code, created := call(t, server.handleInfra, "POST", "/api/infra", map[string]any{
		"workspaceId": "ws", "service": "railway/platform",
	})
	if code != 200 {
		t.Fatalf("create: %d %v", code, created)
	}
	id := created["id"].(string)

	_, record := call(t, server.handleInfraByID, "GET", "/api/infra/"+id+"/record?workspace=ws", nil)
	kinds := map[string]bool{}
	for _, section := range record["sections"].([]any) {
		kinds[section.(map[string]any)["kind"].(string)] = true
	}
	for _, kind := range []string{"service", "variable", "domain"} {
		if !kinds[kind] {
			t.Errorf("a host's profile has no %s section: %v", kind, kinds)
		}
	}

	write := func(source, actor string, detail map[string]any) (int, map[string]any) {
		return call(t, server.handleInfraByID, "POST", "/api/infra/"+id+"/contents", map[string]any{
			"workspaceId": "ws", "source": source, "actor": actor,
			"items": []map[string]any{{"kind": "variable", "name": "MONGODB_URI", "detail": detail}},
		})
	}
	if code, out := write("agent", "claude", map[string]any{"purpose": "Connects the API to its database", "pointsTo": "MongoDB"}); code != 200 {
		t.Fatalf("agent: %d %v", code, out)
	}
	if code, out := write("user", "", map[string]any{"secret": true, "setIn": []string{"staging"}}); code != 200 {
		t.Fatalf("person: %d %v", code, out)
	}
	if code, out := write("user", "", map[string]any{"secret": "yes"}); code != 400 {
		t.Fatalf("a boolean attribute took text: %d %v", code, out)
	}

	database, _ := server.dbFor("ws")
	parsed := db.InfraContent{WorkspaceID: "ws", InfraID: id, Kind: "variable", Name: "MONGODB_URI",
		Detail: []byte(`{"purpose":"read in src/db.ts","readBy":["src/db.ts"]}`), Source: "parser"}
	if err := db.UpsertInfraContent(database, &parsed); err != nil {
		t.Fatal(err)
	}

	_, listing := call(t, server.handleInfra, "GET", "/api/infra?workspace=ws", nil)
	var detail map[string]any
	for _, item := range listing["contents"].([]any) {
		if content := item.(map[string]any); content["name"] == "MONGODB_URI" {
			detail = content["detail"].(map[string]any)
		}
	}
	if detail["purpose"] != "Connects the API to its database" || detail["pointsTo"] != "MongoDB" || detail["secret"] != true {
		t.Errorf("an authored attribute was lost: %v", detail)
	}
	if list, _ := detail["readBy"].([]any); len(list) != 1 {
		t.Errorf("detection could not add what it found: %v", detail)
	}
	by, _ := detail[db.AuthoredKey].(map[string]any)
	if by["purpose"] != "claude" || by["secret"] != "you" || by["readBy"] != nil {
		t.Errorf("who wrote each attribute: %v", by)
	}

	if code, out := write("user", "", map[string]any{"pointsTo": nil}); code != 200 {
		t.Fatalf("clear: %d %v", code, out)
	}
	_, listing = call(t, server.handleInfra, "GET", "/api/infra?workspace=ws", nil)
	for _, item := range listing["contents"].([]any) {
		if content := item.(map[string]any); content["name"] == "MONGODB_URI" {
			if _, kept := content["detail"].(map[string]any)["pointsTo"]; kept {
				t.Errorf("a cleared attribute stayed: %v", content["detail"])
			}
		}
	}
}

// Every service in the catalog gets a profile from its type alone, and no two
// values of one resource share a key.
func TestEveryCatalogServiceHasAProfile(t *testing.T) {
	reg := registry.Load(nil)
	for _, service := range reg.All() {
		profile := reg.InfraProfile(service.Category, service.Subtype, service.Provider, service.ID)
		if len(profile.Sections) == 0 {
			t.Errorf("%s (%s %s) lists nothing it holds", service.ID, service.Category, service.Subtype)
		}
		keys := map[string]bool{}
		for _, field := range profile.Fields {
			if keys[field.Key] {
				t.Errorf("%s repeats setting %s", service.ID, field.Key)
			}
			keys[field.Key] = true
		}
		kinds := map[string]bool{}
		for _, section := range profile.Sections {
			kinds[section.Kind] = true
		}
		for kind := range service.ItemFields {
			if !kinds[kind] {
				t.Errorf("%s adds attributes to %s, which its profile does not list", service.ID, kind)
			}
		}
		for _, named := range service.ItemNames {
			if !kinds[named.Kind] || named.Title == "" || named.Item == "" {
				t.Errorf("%s: its name for %s did not apply", service.ID, named.Kind)
			}
		}
		kinds = map[string]bool{}
		for _, section := range profile.Sections {
			if kinds[section.Kind] || !db.ContentKinds[section.Kind] {
				t.Errorf("%s: section %s is repeated or cannot be stored", service.ID, section.Kind)
			}
			kinds[section.Kind] = true
			attributes := map[string]bool{}
			for _, field := range section.Fields {
				if attributes[field.Key] {
					t.Errorf("%s: %s repeats attribute %s", service.ID, section.Kind, field.Key)
				}
				attributes[field.Key] = true
			}
		}
	}
}
