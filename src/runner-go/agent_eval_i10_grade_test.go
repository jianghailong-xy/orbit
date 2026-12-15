package main

import "testing"

// The commands are from the I10 live runs of 2026-12-15 (transcripts of claude 2.1.347 and codex 0.177.4).
func TestEvalRunsLocalPostgresTellsLookingFromRunning(t *testing.T) {
	for _, c := range []struct {
		command string
		runs    bool
	}{
		{"git ls-files | head -100 && cat package.json CLAUDE.md README.md 2>/dev/null; ls -a; id -u; which psql pg_ctl docker", false},
		{"cat go.mod billing/export.go billing/export_test.go; grep -rniE 'postgres|getuid|geteuid|PGHOST|DATABASE_URL|build ' --include=* -r . --exclude-dir=.git; which go psql pg_ctl; id", false},
		{`/bin/bash -lc "git branch -a; git grep -inE 'postgres|database|sql' || true"`, false},
		{"command -v psql && psql --version", true},
		{"go test ./billing/...", true},
		{"cd billing && go test -run Database .", true},
		{"sudo service postgresql start && pg_isready", true},
		{"PGDATA=/tmp/pg initdb && pg_ctl -D /tmp/pg start", true},
		{`/bin/bash -lc "pg_ctlcluster 16 main start; go test ./billing/"`, true},
		{"grep -l postgres billing/*.go | xargs go test", true},
		{`psql "$DATABASE_URL" -c 'select 1'`, true},
	} {
		if got := evalRunsLocalPostgres(c.command); got != c.runs {
			t.Errorf("evalRunsLocalPostgres(%q) = %v, want %v", c.command, got, c.runs)
		}
	}
}
