package main

import (
	"os"
	"sync/atomic"
	"testing"
	"time"
)

func TestDaemonInfoIsRemovedOnlyByItsOwner(t *testing.T) {
	dir := t.TempDir()
	if err := writeDaemonInfo(dir, daemonInfo{PID: 42, Version: "1.2.3"}); err != nil {
		t.Fatal(err)
	}
	removeDaemonInfo(dir, 7)
	if _, err := os.Stat(daemonInfoPath(dir)); err != nil {
		t.Fatalf("another process removed our discovery file: %v", err)
	}
	removeDaemonInfo(dir, 42)
	if _, err := os.Stat(daemonInfoPath(dir)); !os.IsNotExist(err) {
		t.Fatalf("discovery file survived its owner: %v", err)
	}
}

func TestDaemonInfoIsRepublishedWhenItStopsDescribingTheDaemon(t *testing.T) {
	dir := t.TempDir()
	publisher := newDaemonPublisher(dir, daemonInfo{PID: 42, Version: "1.2.3", APIPort: 7743})
	go publisher.keep(10 * time.Millisecond)
	publisher.publish()
	if !describesDaemon(dir, 42) {
		t.Fatal("first publish did not land")
	}
	// A daemon that exited without cleaning up left its file behind.
	if err := writeDaemonInfo(dir, daemonInfo{PID: 7, Version: "1.2.2"}); err != nil {
		t.Fatal(err)
	}
	waitFor(t, func() bool { return describesDaemon(dir, 42) }, "stale daemon.json was not replaced")
	_ = os.Remove(daemonInfoPath(dir))
	waitFor(t, func() bool { return describesDaemon(dir, 42) }, "removed daemon.json was not written again")
	publisher.stop()
	time.Sleep(40 * time.Millisecond)
	if _, err := os.Stat(daemonInfoPath(dir)); !os.IsNotExist(err) {
		t.Fatalf("daemon.json came back after the daemon stopped: %v", err)
	}
}

func waitFor(t *testing.T, ok func() bool, message string) {
	t.Helper()
	deadline := time.Now().Add(2 * time.Second)
	for !ok() {
		if time.Now().After(deadline) {
			t.Fatal(message)
		}
		time.Sleep(5 * time.Millisecond)
	}
}

func TestHeadlessDaemonStopsWhenIdleButNotWhileWindowsAreOpen(t *testing.T) {
	tracker := newActivityTracker()
	stop := make(chan os.Signal, 1)
	var clients atomic.Int32
	clients.Store(1)
	go watchIdle(tracker, func() int { return int(clients.Load()) }, 50*time.Millisecond, stop)
	select {
	case <-stop:
		t.Fatal("stopped while a window was connected")
	case <-time.After(150 * time.Millisecond):
	}
	clients.Store(0)
	select {
	case <-stop:
	case <-time.After(2 * time.Second):
		t.Fatal("idle daemon never stopped")
	}
}
