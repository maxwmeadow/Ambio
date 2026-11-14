//go:build !windows

package main

import (
	"fmt"
	"os"
)

func runAgentCatalog(_ []string) {
	fmt.Fprintln(os.Stderr, "archd agent-catalog is only used on Windows")
	os.Exit(2)
}
