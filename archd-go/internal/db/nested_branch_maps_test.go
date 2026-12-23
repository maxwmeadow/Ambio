package db

import "testing"

func TestNestedMapKeepsSharedParentsAndSeparateChildren(t *testing.T) {
	state := nestedMap{Repos: map[string]*repositoryMap{}, Shared: map[string]bool{}}
	for _, folder := range []string{"app", "app/services/api"} {
		state.Repos[folder] = &repositoryMap{Active: "main", Branches: map[string]nestedLayer{}}
	}
	// A previously web-only group now also contains an API system. No old
	// branch should be able to shadow its shared name.
	name := mapSystemKey("checkout", "name")
	state.Repos["app"].Branches["feature"] = nestedLayer{Layer: MapLayer{name: {To: "Old name"}}}
	live := MapModel{
		name:                                     "Checkout",
		mapSystemKey("checkout", "exists"):       "1",
		mapSystemKey("cart", "exists"):           "1",
		mapSystemKey("cart", "parent"):           "checkout",
		mapSystemKey("pricing", "exists"):        "1",
		mapSystemKey("pricing", "parent"):        "checkout",
		mapFileKey("app/shared.ts"):              "cart",
		mapFileKey("app/services/api/shared.ts"): "pricing",
		mapFileKey("app-other/shared.ts"):        mapFileUnassigned,
	}
	shared, parts := state.split(live)
	if shared.Name("checkout") != "Checkout" || !parts["app"].has("cart") || !parts["app/services/api"].has("pricing") {
		t.Fatalf("unexpected system ownership: %v", parts)
	}
	if shared[mapFileKey("app-other/shared.ts")] != mapFileUnassigned || state.Repos["app"].resolve("feature").Name("checkout") != "" {
		t.Fatalf("folder or branch leaked across ownership: %v", state)
	}
	delete(live, mapFileKey("app/services/api/shared.ts"))
	shared, _ = state.split(live)
	if !shared.has("checkout") {
		t.Fatal("removing an API file made the parent private to web")
	}
}

func TestNestedBranchReplacementKeepsExistingChildren(t *testing.T) {
	repo := repositoryMap{Branches: map[string]nestedLayer{}}
	repo.selectBranch(RepositoryBranch{Branch: "main"})
	repo.selectBranch(RepositoryBranch{Branch: "feature", Base: "main", Origin: "first"})
	row := repo.Branches["feature"]
	row.Layer = MapLayer{mapSystemKey("cart", "exists"): {To: "1"}}
	repo.Branches["feature"] = row
	repo.selectBranch(RepositoryBranch{Branch: "child", Parent: "feature", Base: "main"})
	repo.selectBranch(RepositoryBranch{Branch: "feature", Base: "main", Origin: "second"})
	if repo.resolve("feature").has("cart") || !repo.resolve("child").has("cart") {
		t.Fatal("reusing a branch name changed its child's inherited map")
	}
}
