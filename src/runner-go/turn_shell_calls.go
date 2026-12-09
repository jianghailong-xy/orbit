package main

import (
	"sync"
	"time"
)

// claudeShellTools are Claude Code's tools that run an agent's command in a shell of its own: Bash (Git Bash
// on Windows) and, on Windows, PowerShell.
var claudeShellTools = map[string]bool{"Bash": true, "PowerShell": true}

// kimiShellTools are Kimi Code's: Bash, and Terminal, its other spelling of it (kimiToolStartsBackgroundShell).
var kimiShellTools = map[string]bool{"Bash": true, "Terminal": true}

// openShellCalls follows the shell calls an engine has open: each call of one of tools from its `tool_use`
// until its `tool_result`. A stop reads from it since when the commands it cuts have been running, which is
// how the runner tells a stopped turn's commands from every other process the CLI keeps (listTurnCommands).
// A call that starts a background shell is answered at once, so it is open for no longer than that.
type openShellCalls struct {
	tools map[string]bool
	mu    sync.Mutex
	open  map[string]time.Time
}

// observe records one transcript event of the session.
func (c *openShellCalls) observe(eventType string, payload map[string]interface{}) {
	switch eventType {
	case evToolUse:
		if id := asString(payload["id"]); id != "" && c.tools[asString(payload["name"])] {
			c.mu.Lock()
			if c.open == nil {
				c.open = map[string]time.Time{}
			}
			c.open[id] = time.Now()
			c.mu.Unlock()
		}
	case evToolResult:
		c.mu.Lock()
		delete(c.open, asString(payload["toolUseId"]))
		c.mu.Unlock()
	}
}

// openSince is when the earliest shell call still open was made; zero when none is open.
func (c *openShellCalls) openSince() time.Time {
	c.mu.Lock()
	defer c.mu.Unlock()
	var since time.Time
	for _, at := range c.open {
		if since.IsZero() || at.Before(since) {
			since = at
		}
	}
	return since
}
