//go:build !windows

package main

import (
	"fmt"
	"os"
)

const windowShownCommand = "window-shown"

func runWindowShown([]string) {
	fmt.Fprintln(os.Stderr, "window-shown is only for Windows")
	os.Exit(2)
}
