package main

import (
	"errors"
	"fmt"
	"path/filepath"
	"regexp"
	"sort"
	"strings"
	"time"
)

// The MCP servers orbit-gate.ts registers (pi.registerMcpServer, docs/pi-runtime-contract.md §5): Orbit's own and
// the agent's. Each is reached through codemode, and every call, a codemode script's inner calls included, passes
// the gate's tool_call like any tool (§4), so a server's tools are asked for, refused or allowed by the session's
// permission mode (pi_permissions.go) and never trusted for being MCP.
//
// PI resolves a server's env and header values ("!cmd" runs a command, "$NAME" expands), so each is written as a
// literal; and it starts a stdio server with its own environment under the declared one, so a server of the
// agent's is given PI's credentials and PI's own variables blank.

// piMCPToolCallTimeout is how long PI lets one call to Orbit's server run (its `timeout`, in seconds). `orbit mcp`
// is told, so a call that waits for a person returns before it (handOffOwnerWait).
const piMCPToolCallTimeout = 300 * time.Second

var piMCPServerNamePattern = regexp.MustCompile(`^[A-Za-z0-9_-]+$`)

// piMCPServers is what the gate registers for a session.
func piMCPServers(job *ClaimedSession) (map[string]map[string]interface{}, error) {
	command := orbitCLIExecutable()
	if !filepath.IsAbs(command) {
		return nil, withErrorCode(failureCodeEngineStateUnusable, errors.New("PI_MCP_UNAVAILABLE: cannot resolve the orbit executable for the Orbit MCP server"))
	}
	env := map[string]interface{}{}
	for _, pair := range orbitMCPDeclaredEnv(job, piMCPToolCallTimeout) {
		env[pair["name"]] = piLiteralConfigValue(pair["value"])
	}
	servers := map[string]map[string]interface{}{"orbit": {
		"command": command, "args": []string{"mcp"}, "env": env,
		"exposure": piMCPExposure, "timeout": int(piMCPToolCallTimeout / time.Second),
	}}
	names := make([]string, 0, len(job.Agent.McpConfig))
	for name := range job.Agent.McpConfig {
		names = append(names, name)
	}
	sort.Strings(names)
	for _, name := range names {
		if name == "orbit" {
			continue // Orbit's own server is not the agent's to replace, as on every runtime
		}
		server, err := piAgentMCPServer(name, mapValue(job.Agent.McpConfig[name]))
		if err != nil {
			return nil, err
		}
		servers[name] = server
	}
	return servers, nil
}

func piAgentMCPServer(name string, entry map[string]interface{}) (map[string]interface{}, error) {
	if !piMCPServerNamePattern.MatchString(name) || entry == nil {
		return nil, fmt.Errorf("PI_MCP_INVALID: MCP server %q has no usable declaration", name)
	}
	server := map[string]interface{}{"exposure": piMCPExposure}
	if command := firstString(entry, "command"); command != "" {
		if !filepath.IsAbs(command) {
			return nil, fmt.Errorf("PI_MCP_INVALID: MCP server %q must name an absolute command", name)
		}
		args := []string{}
		for _, value := range sliceValue(entry["args"]) {
			text, ok := value.(string)
			if !ok {
				return nil, fmt.Errorf("PI_MCP_INVALID: MCP server %q has a non-string argument", name)
			}
			args = append(args, text)
		}
		env := map[string]interface{}{}
		keys, _ := piGateScrub()
		for _, key := range keys {
			env[key] = ""
		}
		for key, value := range mapValue(entry["env"]) {
			text, ok := value.(string)
			if !ok || sessionContextEnvKey(key) || strings.HasPrefix(strings.ToUpper(key), "PI_") {
				return nil, fmt.Errorf("PI_MCP_INVALID: MCP server %q sets %s, which Orbit does not let it set", name, key)
			}
			env[key] = piLiteralConfigValue(text)
		}
		server["command"], server["args"], server["env"] = command, args, env
		if cwd := firstString(entry, "cwd"); cwd != "" {
			if !filepath.IsAbs(cwd) {
				return nil, fmt.Errorf("PI_MCP_INVALID: MCP server %q must name an absolute cwd", name)
			}
			server["cwd"] = cwd
		}
		return server, nil
	}
	url := firstString(entry, "url")
	if transport := strings.ToLower(firstString(entry, "type", "transport")); transport == "sse" {
		return nil, fmt.Errorf("PI_MCP_UNSUPPORTED: SSE MCP server %q is not supported by Pi; use its streamable HTTP endpoint", name)
	}
	if !strings.HasPrefix(url, "https://") && !strings.HasPrefix(url, "http://") {
		return nil, fmt.Errorf("PI_MCP_INVALID: MCP server %q names neither an absolute command nor an HTTP URL", name)
	}
	headers := map[string]interface{}{}
	for key, value := range mapValue(entry["headers"]) {
		text, ok := value.(string)
		if !ok {
			return nil, fmt.Errorf("PI_MCP_INVALID: MCP server %q has a header that is not text", name)
		}
		headers[key] = piLiteralConfigValue(text)
	}
	server["url"], server["headers"] = url, headers
	return server, nil
}
