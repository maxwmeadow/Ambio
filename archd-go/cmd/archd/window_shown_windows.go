package main

import (
	"fmt"
	"os"
	"runtime"
	"strconv"
	"unsafe"

	"golang.org/x/sys/windows"
)

const windowShownCommand = "window-shown"

// windowShownGrid is how many points are looked at along each side.
const windowShownGrid = 12

type windowRect struct{ left, top, right, bottom int32 }

// runWindowShown prints how much of a window a person can see, from 0 to 100:
// the share of a grid of points over it where it is the window on top. Windows
// says whether a window is minimized, but not whether another one covers it.
func runWindowShown(args []string) {
	if len(args) != 1 {
		fmt.Fprintln(os.Stderr, "usage: archd window-shown <window handle>")
		os.Exit(2)
	}
	handle, err := strconv.ParseUint(args[0], 10, 64)
	if err != nil {
		fmt.Fprintln(os.Stderr, "invalid window handle")
		os.Exit(2)
	}
	fmt.Println(windowShown(uintptr(handle)))
}

func windowShown(window uintptr) int {
	user := windows.NewLazySystemDLL("user32.dll")
	// Real pixels, for the window's edges and the points alike, on displays of any scale.
	runtime.LockOSThread()
	defer runtime.UnlockOSThread()
	if aware := user.NewProc("SetThreadDpiAwarenessContext"); aware.Find() == nil {
		const perMonitorV2 = ^uintptr(3) // -4
		aware.Call(perMonitorV2)
	}
	if visible, _, _ := user.NewProc("IsWindowVisible").Call(window); visible == 0 {
		return 0
	}
	if minimized, _, _ := user.NewProc("IsIconic").Call(window); minimized != 0 {
		return 0
	}
	// A window on another virtual desktop is visible but cloaked.
	const cloakedAttribute = 14
	var cloaked uint32
	windows.NewLazySystemDLL("dwmapi.dll").NewProc("DwmGetWindowAttribute").Call(window, cloakedAttribute, uintptr(unsafe.Pointer(&cloaked)), unsafe.Sizeof(cloaked))
	if cloaked != 0 {
		return 0
	}
	var rect windowRect
	if ok, _, _ := user.NewProc("GetWindowRect").Call(window, uintptr(unsafe.Pointer(&rect))); ok == 0 {
		return 0
	}
	at, ancestor := user.NewProc("WindowFromPoint"), user.NewProc("GetAncestor")
	const root = 2
	seen := 0
	for row := int32(0); row < windowShownGrid; row++ {
		for column := int32(0); column < windowShownGrid; column++ {
			x := rect.left + (rect.right-rect.left)*(2*column+1)/(2*windowShownGrid)
			y := rect.top + (rect.bottom-rect.top)*(2*row+1)/(2*windowShownGrid)
			// POINT is passed by value, both halves in one register.
			top, _, _ := at.Call(uintptr(uint32(x)) | uintptr(uint32(y))<<32)
			if top == 0 {
				continue // Off every display.
			}
			if owner, _, _ := ancestor.Call(top, root); owner == window {
				seen++
			}
		}
	}
	return seen * 100 / (windowShownGrid * windowShownGrid)
}
