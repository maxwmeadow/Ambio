package api

import (
	"encoding/json"
	"net/http"
	"testing"

	"ambio.local/archd/internal/db"
)

func TestSystemColorEndpointPreservesGeometryAndValidatesHex(t *testing.T) {
	server := meaningServer(t)
	sqlDB := mustDB(t, server)
	w, h := 620.0, 420.0
	if err := db.UpsertSystem(sqlDB, db.System{
		ID: "orders", WorkspaceID: "ws", Name: "Orders", Source: "user",
		PositionX: 42, PositionY: 84, Width: &w, Height: &h,
	}); err != nil {
		t.Fatal(err)
	}

	// Set a 3-digit hex color; it should normalize to lowercase #rrggbb and keep geometry.
	setRes := send(t, server, http.MethodPost, "/api/systems/orders/color", map[string]any{
		"workspaceId": "ws",
		"color":       "#3AF",
	})
	if setRes.Code != http.StatusOK {
		t.Fatalf("set color failed: %d %s", setRes.Code, setRes.Body.String())
	}
	var updated db.System
	if err := json.Unmarshal(setRes.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if updated.Color == nil || *updated.Color != "#33aaff" {
		t.Fatalf("expected #33aaff, got %+v", updated.Color)
	}
	if updated.PositionX != 42 || updated.PositionY != 84 || updated.Width == nil || *updated.Width != 620 {
		t.Fatalf("geometry was altered: %+v", updated)
	}

	// Empty string clears color back to nil.
	clearRes := send(t, server, http.MethodPost, "/api/systems/orders/color", map[string]any{
		"workspaceId": "ws",
		"color":       "",
	})
	if clearRes.Code != http.StatusOK {
		t.Fatalf("clear color failed: %d %s", clearRes.Code, clearRes.Body.String())
	}
	if err := json.Unmarshal(clearRes.Body.Bytes(), &updated); err != nil {
		t.Fatal(err)
	}
	if updated.Color != nil {
		t.Fatalf("expected nil color after clear, got %+v", updated.Color)
	}

	// Invalid color returns 400.
	badRes := send(t, server, http.MethodPost, "/api/systems/orders/color", map[string]any{
		"workspaceId": "ws",
		"color":       "not-a-color",
	})
	if badRes.Code != http.StatusBadRequest {
		t.Fatalf("expected 400 on invalid color, got %d %s", badRes.Code, badRes.Body.String())
	}
}
