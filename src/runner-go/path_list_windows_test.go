package main

import (
	"os"
	"path/filepath"
	"strings"
	"testing"
)

// A Windows PATH is split on ";": a ":" is part of every drive-letter entry, and splitting there would cut
// C:\Windows into "C" and "\Windows". Entries that differ only in case are one directory.
func TestUnionPathKeepsWindowsDriveLetters(t *testing.T) {
	got := unionPath(`C:\Windows\system32;C:\Program Files\Git\cmd;C:\Windows\system32`,
		`;c:\windows\System32;C:\Users\walker\.local\bin;`)
	want := `C:\Windows\system32;C:\Program Files\Git\cmd;C:\Users\walker\.local\bin`
	if got != want {
		t.Fatalf("unionPath = %q, want %q", got, want)
	}
}

func TestPathContainsIgnoresCaseOnWindows(t *testing.T) {
	path := `C:\Windows\system32;C:\Users\walker\.local\bin`
	if !pathContains(path, `c:\users\WALKER\.local\bin`) {
		t.Fatal("pathContains missed an entry that differs only in case")
	}
	if pathContains(path, `C:\Users\walker\.local`) {
		t.Fatal("pathContains matched a parent of an entry")
	}
}

// writeEmptyFile makes an empty file at dir\name: on Windows a file is executable by its extension alone.
func writeEmptyFile(t *testing.T, dir, name string) string {
	t.Helper()
	full := filepath.Join(dir, name)
	if err := os.WriteFile(full, nil, 0o644); err != nil {
		t.Fatal(err)
	}
	return full
}

// lookPathIn finds a bin the way Windows runs it: by each PATHEXT extension in order, in each PATH entry in
// order, with no execute bit to ask about.
func TestLookPathInHonoursPathExt(t *testing.T) {
	t.Setenv("PATHEXT", ".COM;.EXE;.BAT;.CMD")
	first, second := t.TempDir(), t.TempDir()
	writeEmptyFile(t, first, "claude") // no extension: Windows does not run it
	claude := writeEmptyFile(t, second, "claude.exe")
	codexCmd := writeEmptyFile(t, first, "codex.cmd")
	codexExe := writeEmptyFile(t, first, "codex.exe")
	if err := os.Mkdir(filepath.Join(first, "git.exe"), 0o755); err != nil {
		t.Fatal(err)
	}
	path := first + ";;" + second

	for _, tc := range []struct{ bin, want string }{
		{"claude", claude},
		{"codex", codexExe}, // .EXE comes before .CMD in PATHEXT
		{"codex.cmd", codexCmd},
		{"CODEX.CMD", filepath.Join(first, "CODEX.CMD")},
		{"git", ""}, // a directory named git.exe is not an executable
		{"bash", ""},
	} {
		got, ok := lookPathIn(tc.bin, path)
		if tc.want == "" {
			if ok {
				t.Errorf("lookPathIn(%q) = %q, want not found", tc.bin, got)
			}
			continue
		}
		if !ok || !strings.EqualFold(got, tc.want) {
			t.Errorf("lookPathIn(%q) = %q, %v, want %q", tc.bin, got, ok, tc.want)
		}
	}

	t.Setenv("PATHEXT", ".CMD")
	if got, _ := lookPathIn("codex", path); !strings.EqualFold(got, codexCmd) {
		t.Errorf("with PATHEXT=.CMD lookPathIn(codex) = %q, want %q", got, codexCmd)
	}
	if got, ok := lookPathIn("claude", path); ok {
		t.Errorf("with PATHEXT=.CMD lookPathIn(claude) = %q, want not found", got)
	}

	t.Setenv("PATHEXT", "")
	if got, _ := lookPathIn("codex", path); !strings.EqualFold(got, codexExe) {
		t.Errorf("without PATHEXT lookPathIn(codex) = %q, want the default's %q", got, codexExe)
	}
}

// A Windows sign-in's PATH is the machine's, then the user's, then the tool directories that are missing.
func TestComposeWindowsLoginPath(t *testing.T) {
	machine := `C:\Windows\system32;C:\Windows;C:\Program Files\Git\cmd;C:\Program Files\nodejs\`
	user := `C:\Users\walker\AppData\Local\Microsoft\WindowsApps;c:\windows\system32`
	tools := []string{`C:\Users\walker\AppData\Roaming\npm`, `C:\Program Files\Git\cmd`, `C:\Program Files\Git\usr\bin`}
	got := composeWindowsLoginPath(machine, user, `C:\inherited`, tools)
	want := `C:\Windows\system32;C:\Windows;C:\Program Files\Git\cmd;C:\Program Files\nodejs\;` +
		`C:\Users\walker\AppData\Local\Microsoft\WindowsApps;C:\Users\walker\AppData\Roaming\npm;C:\Program Files\Git\usr\bin`
	if got != want {
		t.Fatalf("login PATH =\n  %q\nwant\n  %q", got, want)
	}

	if got := composeWindowsLoginPath("", "", `C:\inherited`, nil); got != `C:\inherited` {
		t.Fatalf("with nothing in the registry, login PATH = %q, want the inherited one", got)
	}
	t.Setenv("SystemRoot", `D:\Win`)
	if got, want := composeWindowsLoginPath("", "", "", nil), `D:\Win\System32;D:\Win;D:\Win\System32\Wbem`; got != want {
		t.Fatalf("with nothing at all, login PATH = %q, want %q", got, want)
	}
}

// The engine installers' Windows directories lead the service PATH, ~/.local/bin first, and the login
// PATH's entries keep their drive letters behind them.
func TestRunnerEnginePathOnWindows(t *testing.T) {
	t.Setenv("LOCALAPPDATA", `C:\Users\walker\AppData\Local`)
	got := splitPathList(runnerEnginePath(`C:\Users\walker`, `C:\Windows\system32;C:\Program Files\Git\cmd`))
	want := []string{
		`C:\Users\walker\.local\bin`,
		`C:\Users\walker\.opencode\bin`,
		`C:\Users\walker\.kimi-code\bin`,
		`C:\Users\walker\AppData\Local\agy\bin`,
		`C:\Windows\system32`,
		`C:\Program Files\Git\cmd`,
	}
	if len(got) < len(want) {
		t.Fatalf("service PATH = %q, want it to start %q", got, want)
	}
	for i := range want {
		if got[i] != want[i] {
			t.Fatalf("service PATH = %q, want it to start %q", got, want)
		}
	}
	if !installedByOfficialInstaller(`C:\Users\walker\AppData\Local\agy\bin\agy.exe`, `C:\Users\walker`) {
		t.Fatal("agy in %LOCALAPPDATA%\\agy\\bin is not counted as an official install")
	}
}

// The runner's own login PATH on Windows comes from the registry, not a login shell: on any Windows it
// carries the system directory, and never a Unix one.
func TestLoginPathOnWindowsReadsTheRegistry(t *testing.T) {
	t.Setenv("SHELL", "")
	t.Setenv("PATH", "")
	got := loginPath()
	if !pathContains(got, filepath.Join(os.Getenv("SystemRoot"), "System32")) {
		t.Fatalf("login PATH = %q, want the system directory in it", got)
	}
	if strings.Contains(got, "/usr/bin") {
		t.Fatalf("login PATH = %q, a Unix default", got)
	}
}
