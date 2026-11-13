package infradetect

import "testing"

func TestAFacadeInTheRolesOwnFolderImplementsIt(t *testing.T) {
	result := Analyze(inputs(
		map[string]string{"pg": "src/infra/db/postgres.ts", "index": "src/infra/db/index.ts",
			"migrate": "src/infra/db/migrate.ts", "repo": "src/repos/bookings.ts"},
		[][2]string{{"index", "pg"}, {"migrate", "index"}, {"repo", "index"}},
		map[string][]string{"pg": {"pg"}}, nil,
	))
	pg := find(result, "postgresql/postgres")
	if pg == nil || !edgeTo(pg, "IMPLEMENTS", "pg") || !edgeTo(pg, "IMPLEMENTS", "index") {
		t.Fatalf("the adapter and its facade implement Postgres: %+v", pg)
	}
	if !edgeTo(pg, "USES", "repo") || !edgeTo(pg, "USES", "migrate") {
		t.Errorf("what imports the facade uses Postgres: %+v", pg.Edges)
	}
}

func TestAnEntryPointBesideTheAdapterUsesIt(t *testing.T) {
	// magna: backend/main.py imports the rclpy adapter beside it; nothing
	// imports main.py, so it is the app, and what it loads is no stand-in.
	result := Analyze(inputs(
		map[string]string{"logs": "backend/logs.py", "main": "backend/main.py", "history": "backend/history.py",
			"view": "backend/routes.py", "css": "web/src/index.css", "app": "web/src/main.jsx", "ros": "web/src/Flow.jsx"},
		[][2]string{{"main", "logs"}, {"main", "history"}, {"view", "logs"}, {"app", "ros"}, {"app", "css"}},
		map[string][]string{"logs": {"rclpy"}, "ros": {"roslib"}}, nil,
	))
	ros := find(result, "ros/ros2")
	if ros == nil || edgeTo(ros, "IMPLEMENTS", "main") || !edgeTo(ros, "USES", "main") {
		t.Fatalf("main.py uses ROS through logs.py: %+v", ros)
	}
	for _, impl := range ros.Implementations {
		if impl.Ref == "backend/history.py" || impl.Ref == "web/src/index.css" {
			t.Errorf("%s is no stand-in", impl.Ref)
		}
	}
}

func TestModulesOfAFlatAppPackageUseTheAdapter(t *testing.T) {
	// cse-498-kohler: server/app holds the Groq adapter beside the app's
	// modules and its database module.
	result := Analyze(inputs(
		map[string]string{"gen": "server/app/generation.py", "db": "server/app/db.py",
			"orders": "server/app/orders.py", "work": "server/app/work.py", "help": "server/app/help_chat.py"},
		[][2]string{{"orders", "gen"}, {"work", "gen"}, {"help", "gen"}, {"orders", "db"}},
		map[string][]string{"gen": {"anthropic"}, "db": {"psycopg"}}, nil,
	))
	llm := find(result, "anthropic/api")
	if llm == nil || !edgeTo(llm, "IMPLEMENTS", "gen") {
		t.Fatalf("generation.py is the adapter: %+v", llm)
	}
	for _, id := range []string{"orders", "work", "help"} {
		if edgeTo(llm, "IMPLEMENTS", id) || !edgeTo(llm, "USES", id) {
			t.Errorf("%s uses the adapter, it does not implement the role: %+v", id, llm.Edges)
		}
	}
}
