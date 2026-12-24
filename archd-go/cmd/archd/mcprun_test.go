package main

import (
	"os"
	"os/exec"
	"path/filepath"
	"reflect"
	"strings"
	"testing"
)

func TestMCPRuntimeRunsAnInstalledScriptDirectly(t *testing.T) {
	script := filepath.Join(t.TempDir(), "ambio-mcp.mjs")
	got := mcpRuntimeArgs(script, []string{"--ambio-host=codex"})
	if want := []string{script, "--ambio-host=codex"}; !reflect.DeepEqual(got, want) {
		t.Fatalf("got %v, want %v", got, want)
	}
}

// An AppImage is mounted somewhere new for each run, so the script is found
// through APPDIR and still receives the host argument.
func TestMCPRuntimeLoadsAScriptFromInsideTheAppImage(t *testing.T) {
	node, err := exec.LookPath("node")
	if err != nil {
		t.Skip("node is not installed")
	}
	mount := filepath.Join(t.TempDir(), "mount & 'quotes'")
	if err := os.MkdirAll(filepath.Join(mount, "resources", "mcp"), 0o755); err != nil {
		t.Fatal(err)
	}
	source := `import fs from "node:fs"
console.log(process.argv.find(arg => arg.startsWith("--ambio-host=")), process.env.AMBIO_ADAPTERS_DIR, fs.readFileSync(0, "utf8"))`
	if err := os.WriteFile(filepath.Join(mount, "resources", "mcp", "ambio-mcp.mjs"), []byte(source), 0o644); err != nil {
		t.Fatal(err)
	}
	cmd := exec.Command(node, mcpRuntimeArgs("resources/mcp/ambio-mcp.mjs", []string{"--ambio-host=codex"})...)
	cmd.Env = append(os.Environ(), "APPDIR="+mount, "AMBIO_ADAPTERS_DIR=")
	cmd.Stdin = strings.NewReader("over stdio")
	out, err := cmd.CombinedOutput()
	if err != nil {
		t.Fatalf("%v: %s", err, out)
	}
	want := "--ambio-host=codex " + filepath.Join(mount, "resources", "adapters") + " over stdio"
	if strings.TrimSpace(string(out)) != want {
		t.Fatalf("got %q, want %q", out, want)
	}
}
