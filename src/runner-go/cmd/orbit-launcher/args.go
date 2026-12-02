// Command orbit-launcher starts the Orbit runner in the background on Windows, for the per-user logon task that
// `orbit register` creates (service_windows_task.go). It is built as a GUI program (-ldflags -H=windowsgui), so
// Task Scheduler opens no console window for it: the task's Hidden setting does not hide a console program's
// window. It starts the runner with a console that has no window (CREATE_NO_WINDOW), which the runner's own
// children inherit; appends the runner's output to its log; ties the runner's life to its own with a job that
// ends the runner when the launcher is ended; starts the runner again when it exits to restart into a
// self-update; and otherwise exits with the runner's exit code.
//
//	orbit-launcher.exe -log <file> [-env NAME=VALUE]... -- <program> [args...]
package main

import (
	"errors"
	"strings"
)

type launch struct {
	log  string
	env  []string
	argv []string
}

// parseArgs reads the launcher's command line: what it was given, or why it cannot run.
func parseArgs(args []string) (launch, error) {
	var l launch
	for i := 0; i < len(args); i++ {
		switch a := args[i]; a {
		case "--":
			l.argv = args[i+1:]
			if l.log == "" {
				return l, errors.New("no -log file given")
			}
			if len(l.argv) == 0 {
				return l, errors.New("no program given after --")
			}
			return l, nil
		case "-log", "-env":
			if i+1 >= len(args) {
				return l, errors.New(a + " needs a value")
			}
			i++
			if a == "-log" {
				l.log = args[i]
			} else if !strings.Contains(args[i], "=") {
				return l, errors.New("-env takes NAME=VALUE, not " + args[i])
			} else {
				l.env = append(l.env, args[i])
			}
		default:
			return l, errors.New("unknown argument " + a)
		}
	}
	return l, errors.New("no -- before the program")
}
