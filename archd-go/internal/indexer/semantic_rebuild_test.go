package indexer

import (
	"os"
	"path/filepath"
	"testing"

	"ambio.local/archd/internal/db"
	"ambio.local/archd/internal/hub"
)

func TestIndexAndEvidenceRefreshLeaveArchitectureToAuthors(t *testing.T) {
	sqlDB, err := db.Open(t.TempDir())
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(func() { _ = sqlDB.Close() })

	projectDir := t.TempDir()
	fixture := map[string]string{
		"main.py": `from integrations import EmailClient, SlackClient
from services.reporting import summarize
from services.task_service import TaskService


if __name__ == "__main__":
    service = TaskService()
    task_one = service.create_task("Write project scaffold")
    service.create_task("Review task model")
    service.create_task("Wire service layer")
    service.complete_task(task_one.id)
    print(summarize(service.store))
`,
		"integrations/__init__.py": `from .email_client import EmailClient
from .slack_client import SlackClient
`,
		"integrations/email_client.py": `class EmailClient:
    def send(self, to: str, subject: str, body: str) -> None:
        return None
`,
		"integrations/slack_client.py": `class SlackClient:
    def post_message(self, channel: str, message: str) -> None:
        return None
`,
		"models/__init__.py": `from .task import Task
from .priority import Priority
`,
		"models/task.py": `from dataclasses import dataclass
from datetime import datetime

@dataclass
class Task:
    id: str
    title: str
    status: str
    created_at: datetime
`,
		"models/priority.py": `class Priority:
    LOW = "low"
    HIGH = "high"
`,
		"services/__init__.py": `from .task_service import TaskService
`,
		"services/task_service.py": `from models.task import Task
from storage.task_store import TaskStore

class TaskService:
    def __init__(self, store: TaskStore | None = None) -> None:
        self.store = store or TaskStore()

    def create_task(self, title: str, status: str = "todo") -> Task:
        task = Task(title=title, status=status)
        return self.store.add(task)

    def complete_task(self, task_id: str) -> Task | None:
        task = self.store.get(task_id)
        if task is None:
            return None
        task.status = "done"
        return task
`,
		"services/reporting.py": `from storage.task_store import TaskStore

def summarize(store: TaskStore) -> str:
    tasks = store.list()
    return str(len(tasks))
`,
		"storage/__init__.py": `from .task_store import TaskStore
`,
		"storage/task_store.py": `from models.task import Task

class TaskStore:
    def add(self, task: Task) -> Task:
        return task

    def get(self, task_id: str) -> Task | None:
        return None

    def list(self) -> list[Task]:
        return []
`,
	}
	for relPath, content := range fixture {
		writeFixtureFile(t, projectDir, relPath, content)
	}

	root := db.Root{ID: "root", WorkspaceID: "ws", Path: projectDir}
	if err := db.UpsertWorkspace(sqlDB, db.Workspace{ID: "ws", Name: "semantic-fixture"}); err != nil {
		t.Fatal(err)
	}
	if err := db.UpsertRoot(sqlDB, root); err != nil {
		t.Fatal(err)
	}
	if err := IndexRoot(sqlDB, hub.New(), root, nil); err != nil {
		t.Fatal(err)
	}

	files, err := db.GetFilesByRoot(sqlDB, root.ID)
	if err != nil {
		t.Fatal(err)
	}
	if len(files) != len(fixture) {
		t.Fatalf("indexed %d files, want %d", len(files), len(fixture))
	}
	dependencies, err := db.GetDependencies(sqlDB, root.WorkspaceID)
	if err != nil {
		t.Fatal(err)
	}
	if len(dependencies) < 12 {
		t.Fatalf("resolved only %d Python imports; want at least 12 structural edges", len(dependencies))
	}

	systems, err := db.GetSystems(sqlDB, root.WorkspaceID)
	if err != nil || len(systems) != 0 {
		t.Fatalf("indexing created architecture: %#v, %v", systems, err)
	}
	for _, file := range files {
		if file.SystemID != nil {
			t.Fatalf("indexing assigned %s", file.RelPath)
		}
	}

	agent := db.MeaningActor{Kind: "agent", Agent: "test-agent"}
	authoredID := "tasks"
	fileID := files[0].ID
	if _, err := db.ApplyMeaningEdits(sqlDB, root.WorkspaceID, agent, []db.MeaningEdit{
		{Op: db.MeaningCreate, SystemID: authoredID, Name: "Tasks", FileIDs: []string{fileID}},
	}); err != nil {
		t.Fatal(err)
	}
	if _, err := sqlDB.Exec(`DELETE FROM dependencies WHERE workspace_id=? AND src_type='file'`, root.WorkspaceID); err != nil {
		t.Fatal(err)
	}
	if err := RefreshSemanticEvidence(sqlDB, root); err != nil {
		t.Fatal(err)
	}
	after, err := db.GetFilesByRoot(sqlDB, root.ID)
	if err != nil {
		t.Fatal(err)
	}
	for _, file := range after {
		if file.ID == fileID {
			if file.SystemID == nil || *file.SystemID != authoredID {
				t.Fatalf("evidence refresh detached the authored file: %#v", file)
			}
		} else if file.SystemID != nil {
			t.Fatalf("evidence refresh assigned %s", file.RelPath)
		}
	}
	systems, err = db.GetSystems(sqlDB, root.WorkspaceID)
	if err != nil || len(systems) != 1 || systems[0].ID != authoredID {
		t.Fatalf("evidence refresh changed the systems: %#v, %v", systems, err)
	}
	rebuilt, err := db.GetDependencies(sqlDB, root.WorkspaceID)
	if err != nil || len(rebuilt) < 12 {
		t.Fatalf("evidence refresh did not restore imports: %d, %v", len(rebuilt), err)
	}
}

func writeFixtureFile(t *testing.T, root, relPath, content string) {
	t.Helper()
	absPath := filepath.Join(root, filepath.FromSlash(relPath))
	if err := os.MkdirAll(filepath.Dir(absPath), 0o755); err != nil {
		t.Fatal(err)
	}
	if err := os.WriteFile(absPath, []byte(content), 0o644); err != nil {
		t.Fatal(err)
	}
}
