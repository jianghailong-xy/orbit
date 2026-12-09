package main

import (
	"reflect"
	"testing"
)

func TestTheLauncherReadsItsLogEnvironmentAndProgram(t *testing.T) {
	l, err := parseArgs([]string{"-log", `C:\o\runner.log`, "-env", `ORBIT_HOME=C:\o`, "-env", "HTTPS_PROXY=http://p:3128", "--", `C:\b\orbit.exe`, "run"})
	if err != nil {
		t.Fatal(err)
	}
	want := launch{log: `C:\o\runner.log`, env: []string{`ORBIT_HOME=C:\o`, "HTTPS_PROXY=http://p:3128"}, argv: []string{`C:\b\orbit.exe`, "run"}}
	if !reflect.DeepEqual(l, want) {
		t.Fatalf("parseArgs = %+v, want %+v", l, want)
	}
}

func TestTheLauncherRefusesACommandLineItCannotRun(t *testing.T) {
	for _, args := range [][]string{
		nil,
		{"-log", "x"},
		{"--", "orbit.exe"},
		{"-log", "x", "--"},
		{"-log"},
		{"-log", "x", "-env", "NOEQUALS", "--", "orbit.exe"},
		{"-log", "x", "-what", "--", "orbit.exe"},
	} {
		if _, err := parseArgs(args); err == nil {
			t.Errorf("parseArgs(%q) took it", args)
		}
	}
}
