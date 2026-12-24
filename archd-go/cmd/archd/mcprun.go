package main

import (
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"strconv"
	"strings"
)

// mcpRunCommand is the subcommand agent configs invoke to start Ambio's MCP
// server:
//
//	archd mcp-run <runtime> <script> [args...]
//
// Packaged builds use the Ambio application as <runtime>. Development uses
// Node from the developer's environment. ELECTRON_RUN_AS_NODE=1 makes the
// packaged executable run as Node. The launcher sets it centrally so every
// host only needs a command and arguments.
//
// On Linux <runtime> is the AppImage file, whose contents are mounted at a new
// place for each run. <script> is then relative to that mount, and archd itself
// runs from a copy outside it.
const mcpRunCommand = "mcp-run"

func mcpRunEnv() []string {
	env := append(os.Environ(), "ELECTRON_RUN_AS_NODE=1")
	// The MCP server starts this same binary headless when Ambio is closed,
	// so agents keep working without the app open.
	if self, err := os.Executable(); err == nil {
		env = append(env, "AMBIO_ARCHD_PATH="+self)
	}
	return env
}

// mcpRuntimeArgs is what the runtime is given to run script. A relative script
// lives inside the AppImage: Node is asked to load it from APPDIR, which the
// AppImage sets to its mount, and to look for the recorders there too, since
// they are not beside the copied archd.
func mcpRuntimeArgs(script string, rest []string) []string {
	if filepath.IsAbs(script) || strings.HasPrefix(script, "/") {
		return append([]string{script}, rest...)
	}
	load := `const p=require("path"),d=process.env.APPDIR;` +
		`if(!d){console.error("Ambio's MCP server could not start: its AppImage did not open.");process.exit(1)}` +
		`process.env.AMBIO_ADAPTERS_DIR||=p.join(d,"resources","adapters");` +
		`import(require("url").pathToFileURL(p.join(d,` + strconv.Quote(filepath.ToSlash(script)) + `)).href)`
	return append([]string{"-e", load, "--"}, rest...)
}

func runMCP(args []string) {
	if len(args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: archd mcp-run <runtime> <script> [args...]")
		os.Exit(2)
	}
	runtimePath, err := exec.LookPath(args[0])
	if err != nil {
		fmt.Fprintf(os.Stderr, "Ambio's MCP server could not start: could not find its runtime (%s): %v. "+
			"Open Ambio, then repair this agent in Settings > Agents.\n", args[0], err)
		os.Exit(1)
	}
	os.Exit(execRuntime(runtimePath, mcpRuntimeArgs(args[1], args[2:])))
}
