package main

import (
	"fmt"
	"os"
	"os/exec"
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

func runMCP(args []string) {
	if len(args) < 2 {
		fmt.Fprintln(os.Stderr, "usage: archd mcp-run <runtime> <script> [args...]")
		os.Exit(2)
	}
	runtimePath, err := exec.LookPath(args[0])
	if err != nil {
		fmt.Fprintf(os.Stderr, "Ambio's MCP server could not start: could not find its runtime (%s): %v. "+
			"Use Connect an Agent in Ambio to repair the configuration.\n", args[0], err)
		os.Exit(1)
	}
	os.Exit(execRuntime(runtimePath, args[1:]))
}
