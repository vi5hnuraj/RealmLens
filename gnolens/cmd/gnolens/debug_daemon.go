package main

import (
	"flag"
	"fmt"
	"os"

	"github.com/realmlens/gnolens/debugger"
)

// debugDaemonCommand runs the local JSON-lines debugger control channel on
// stdin/stdout. Next.js starts it as a child process and closes stdin to stop
// it. It never opens a network listener.
func debugDaemonCommand(args []string) error {
	fs := flag.NewFlagSet("debug-daemon", flag.ContinueOnError)
	fs.SetOutput(os.Stderr)
	root := fs.String("root", "", "directory whose child folders are the allowed debug packages")
	if err := fs.Parse(args); err != nil {
		return err
	}
	if *root == "" {
		return fmt.Errorf("debug-daemon needs -root")
	}
	mgr, err := debugger.NewManager(*root)
	if err != nil {
		return err
	}
	defer mgr.Close()
	if err := debugger.ServeDaemon(mgr, os.Stdin, os.Stdout); err != nil {
		return err
	}
	return nil
}
