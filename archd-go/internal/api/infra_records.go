package api

import (
	"bytes"
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"regexp"
	"strings"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/registry"
)

type infraRecordEdit struct {
	Environment string          `json:"environment"`
	Field       string          `json:"field"`
	Revision    *int            `json:"revision"`
	Value       json.RawMessage `json:"value"`
	State       string          `json:"state"`
	Evidence    string          `json:"evidence"`
}

var envVarName = regexp.MustCompile(`^[a-zA-Z_][a-zA-Z0-9_]*$`)

func validateRecordValue(field registry.RecordField, value json.RawMessage) error {
	validString := func(value string) bool { return strings.TrimSpace(value) != "" && len(value) <= 2_000 }
	if len(value) > 16_000 || bytes.Equal(value, []byte("null")) {
		return fmt.Errorf("%s requires a %s value", field.Label, field.Type)
	}
	valid := false
	switch field.Type {
	case "text":
		var text string
		valid = json.Unmarshal(value, &text) == nil && validString(text)
	case "integer":
		var number int
		valid = json.Unmarshal(value, &number) == nil && number > 0
	case "boolean":
		var flag bool
		valid = json.Unmarshal(value, &flag) == nil
	case "list", "env":
		var list []string
		valid = json.Unmarshal(value, &list) == nil && len(list) > 0 && len(list) <= 100
		for _, item := range list {
			valid = valid && validString(item) && (field.Type != "env" || envVarName.MatchString(item))
		}
	}
	if !valid {
		return fmt.Errorf("%s requires %s", field.Label, map[string]string{
			"text": "nonempty text", "integer": "a positive whole number", "boolean": "a boolean value",
			"list": "a list of nonempty strings", "env": "environment variable names",
		}[field.Type])
	}
	return nil
}

func (s *Server) handleInfraRecord(w http.ResponseWriter, r *http.Request, infraID string) {
	workspaceID := r.URL.Query().Get("workspace")
	var body struct {
		Actor string            `json:"actor"`
		Items []infraRecordEdit `json:"items"`
	}
	if r.Method == http.MethodPost {
		if err := json.NewDecoder(http.MaxBytesReader(w, r.Body, 512_000)).Decode(&body); err != nil || len(body.Items) == 0 || len(body.Items) > 100 {
			jsonError(w, "send 1 to 100 infrastructure record edits", 400)
			return
		}
	}
	database, err := s.dbFor(workspaceID)
	if err != nil {
		jsonError(w, err.Error(), 404)
		return
	}
	node, err := db.GetInfraNode(database, infraID)
	if err != nil || node == nil || node.WorkspaceID != workspaceID {
		jsonError(w, "infrastructure resource not found", 404)
		return
	}
	profile := s.currentRegistry().InfraProfile(node.Category, node.Subtype, node.Provider, node.Service)
	fields := profile.Fields
	if r.Method == http.MethodGet {
		entries, err := db.GetInfraRecordEntries(database, workspaceID, infraID, r.URL.Query().Get("history") == "1")
		if err != nil {
			jsonError(w, err.Error(), 500)
			return
		}
		jsonOK(w, map[string]any{"sections": profile.Sections, "fields": fields, "entries": entries})
		return
	}
	byKey := map[string]registry.RecordField{}
	for _, field := range fields {
		byKey[field.Key] = field
	}
	source, author := "user", "You"
	if actor := strings.TrimSpace(body.Actor); actor != "" {
		if len(actor) > 100 {
			jsonError(w, "agent name is too long", 400)
			return
		}
		source, author = "agent", actor
	}
	entries := make([]db.InfraRecordEntry, 0, len(body.Items))
	seen := map[[2]string]bool{}
	for _, item := range body.Items {
		item.Environment = strings.TrimSpace(item.Environment)
		if len(item.Environment) > 100 || strings.ContainsAny(item.Environment, "\r\n\t") || len(item.Evidence) > 1_000 ||
			item.Revision == nil || *item.Revision < 0 {
			jsonError(w, "include a revision and a valid environment and evidence reference", 400)
			return
		}
		slot := [2]string{item.Environment, item.Field}
		if seen[slot] {
			jsonError(w, "a field can only be edited once per environment in a batch", 400)
			return
		}
		seen[slot] = true
		switch item.State {
		case "planned", "confirmed":
			field, ok := byKey[item.Field]
			if !ok {
				jsonError(w, "unknown field for this resource: "+item.Field, 400)
				return
			}
			if err := validateRecordValue(field, item.Value); err != nil {
				jsonError(w, err.Error(), 400)
				return
			}
		case "removed":
			if *item.Revision == 0 {
				jsonError(w, "only an existing field can be removed", 400)
				return
			}
			item.Value = json.RawMessage("null")
		default:
			jsonError(w, "state must be planned, confirmed or removed", 400)
			return
		}
		entries = append(entries, db.InfraRecordEntry{InfraID: infraID, Environment: item.Environment, Field: item.Field,
			Revision: *item.Revision, Value: item.Value, State: item.State, Source: source, Author: author, Evidence: strings.TrimSpace(item.Evidence)})
	}
	saved, err := db.RecordInfraEntries(database, entries)
	if errors.Is(err, db.ErrInfraRecordRevision) {
		jsonError(w, err.Error(), 409)
		return
	}
	if err != nil {
		jsonError(w, err.Error(), 500)
		return
	}
	s.broadcastPatch("infra:record", map[string]string{"workspaceId": workspaceID, "infraId": infraID})
	jsonOK(w, map[string]any{"sections": profile.Sections, "fields": fields, "entries": saved})
}

// validateItemDetail checks the attributes a profile defines for this kind of
// item. Other keys pass: detection and agents record facts a profile does not
// name, and a null clears an attribute.
func validateItemDetail(profile registry.Profile, kind string, detail json.RawMessage) error {
	if len(detail) == 0 || bytes.Equal(detail, []byte("null")) {
		return nil
	}
	var values map[string]json.RawMessage
	if err := json.Unmarshal(detail, &values); err != nil {
		return fmt.Errorf("detail must be an object of attributes")
	}
	for _, section := range profile.Sections {
		if section.Kind != kind {
			continue
		}
		for _, field := range section.Fields {
			value, ok := values[field.Key]
			if !ok || bytes.Equal(value, []byte("null")) {
				continue
			}
			if err := validateRecordValue(field, value); err != nil {
				return err
			}
		}
	}
	return nil
}
