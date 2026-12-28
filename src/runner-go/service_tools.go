package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"net/http"
	"net/url"
	"os"
	"strconv"
	"strings"
)

// Orbit Cloud hosted service tools (docs/cloud-services-design.md §5.2, milestone S4):
// service_create, service_deploy, service_rollback, service_list, service_get, service_logs, service_restart,
// service_stop, service_start, service_grow_disk, service_delete, and service_secret_request.
//
// Gated behind ORBIT_SERVICES (from ClaimedSession.ServicesEnabled, managed-runner-services-gate.ts):
// when off, all twelve tools are omitted from tools/list and orbit capabilities, and stray calls are
// refused with servicesOffMessage.
const envServices = "ORBIT_SERVICES"

const servicesOffMessage = "This Orbit server has no hosted services."

const (
	serviceCreateApprovalToolName   = "orbit_service_create"
	serviceDeployApprovalToolName   = "orbit_service_deploy"
	serviceRollbackApprovalToolName = "orbit_service_rollback"
	serviceRestartApprovalToolName  = "orbit_service_restart"
	serviceStopApprovalToolName     = "orbit_service_stop"
	serviceStartApprovalToolName    = "orbit_service_start"
	serviceGrowDiskApprovalToolName = "orbit_service_grow_disk"
	serviceDeleteApprovalToolName   = "orbit_service_delete"
)

const serviceBetaNotice = "Beta hosted service limits: runs on a single node with no backups and a shared egress address; " +
	"max 3 services per account; 0.25 to 2 CPU cores in 0.25 steps, metered in core-hours until stopped or deleted; " +
	"no exec or cp into a service."

// serviceFoldersRule tells an agent to find out what the app writes before it is lost to a deploy.
const serviceFoldersRule = "A deploy replaces everything on the service's disk except the folders it keeps. " +
	"It keeps by itself every folder the image declares with VOLUME. " +
	"List every other folder the app writes data to in `folders` (uploads, a SQLite file's folder, a database's data directory): each a name and an absolute path, for example uploads at /app/uploads. " +
	"No other folder is kept, /data included: with none listed or declared, nothing is kept after a deploy. " +
	"A listed path wins over the same path from the image. A declared path that Orbit cannot keep is in the component's notKept with the reason. " +
	"Read the app's code or image documentation to find those folders before you create or deploy it."

// serviceDiskRule tells an agent to ask for the room the app needs, by itself.
const serviceDiskRule = "An app has one disk, which its components and folders share. " +
	"Work out how much the app will store and ask for it with `diskGiB`: a whole number of GiB from 4 to the limit an administrator sets (32 unless changed), or 4 GiB for each 0.25 core when left out. " +
	"service_grow_disk makes it larger later; it can never shrink. Each deploy and backup makes a copy of the disk, so the cluster needs room for twice its size, and SERVICE_NO_ROOM says when it has none."

// serviceComponentsRule tells an agent how to describe an app that is more than one program.
const serviceComponentsRule = "An app that is more than one program lists them in `components`: each has its own files, user, port, environment variables, secrets, kept folders and log, and reaches the others by name, for example http://api:8081. " +
	"One component at most has the app's URL (url: true); no route leads to the port of another. " +
	"For a database give {name: \"db\", preset: \"postgres\"} and nothing else: Orbit sets it up, keeps its data, and gives DATABASE_URL to every component that starts after it. " +
	"The components share the cores, memory and disk of the app."

// serviceEnvironmentRule keeps credentials out of the variables that everyone can read.
const serviceEnvironmentRule = "`environment` holds plain values that every reader of the app and its cards sees: never put a credential there, use requiredSecrets and service_secret_request. " +
	"A component gets its image's variables, then `environment`, then its secrets. A name cannot be in both, and ORBIT_* and DATABASE_URL from the preset are Orbit's."

// serviceHostInstructionLine is the always-on line for a session served service_create (the service.host unit).
const serviceHostInstructionLine = "Orbit Cloud can also host a persistent HTTPS service that outlives sessions, with write-only owner secrets " +
	"(service_create / service_deploy; owner card required on create/delete; single-command beta service). Call guide with topic service. " +
	"When the user asks how to preview, deploy, or host an app, mention Orbit Cloud previews and hosted services alongside external options."

// servicesEnv renders the ORBIT_SERVICES value the runner injects at spawn.
func servicesEnv(enabled bool) string {
	if enabled {
		return "on"
	}
	return "off"
}

// serviceToolsEnabledFromEnv reads ORBIT_SERVICES: the one place the service tools ask whether they exist.
func serviceToolsEnabledFromEnv() bool {
	switch strings.ToLower(strings.TrimSpace(os.Getenv(envServices))) {
	case "on", "1", "true", "yes":
		return true
	default:
		return false
	}
}

// serviceCLIOffered reports whether this process lists the hosted service operations:
// inside a session, only when ORBIT_SERVICES is on; outside a session, allowed so the owner's shell
// can reach read routes (and a server with services off answers 404).
func serviceCLIOffered() bool {
	return strings.TrimSpace(os.Getenv("ORBIT_SESSION_ID")) == "" || serviceToolsEnabledFromEnv()
}

// serviceToolNames is the set callServiceTool answers for, and what `orbit mcp` leaves out while the switch is off.
var serviceToolNames = map[string]bool{
	"service_create":         true,
	"service_deploy":         true,
	"service_list":           true,
	"service_get":            true,
	"service_logs":           true,
	"service_rollback":       true,
	"service_restart":        true,
	"service_stop":           true,
	"service_start":          true,
	"service_grow_disk":      true,
	"service_delete":         true,
	"service_secret_request": true,
}

// withoutServiceTools returns tools without the hosted service tools: what `orbit mcp` lists while services are off.
func withoutServiceTools(tools []map[string]interface{}) []map[string]interface{} {
	kept := make([]map[string]interface{}, 0, len(tools))
	for _, tool := range tools {
		if name, _ := tool["name"].(string); serviceToolNames[name] {
			continue
		}
		kept = append(kept, tool)
	}
	return kept
}

func serviceToolDescriptors(obj func(map[string]interface{}, ...string) map[string]interface{}) []map[string]interface{} {
	str := map[string]interface{}{"type": "string"}
	idProp := map[string]interface{}{"type": "string", "description": "The hosted service's id, from service_create or service_list."}
	fromProp := obj(map[string]interface{}{
		"sandboxId": map[string]interface{}{"type": "string", "description": "Promote the filesystem of a running Linux sandbox owned by this account."},
		"image":     map[string]interface{}{"type": "string", "description": "Unpack a public OCI image ref (resolved to its @sha256 digest)."},
	})
	fromProp["description"] = "Source filesystem: set exactly one of sandboxId (running Linux sandbox) or image (public OCI image)."
	nullable := func(kind string) []string { return []string{kind, "null"} }
	environmentProp := map[string]interface{}{"type": "object", "additionalProperties": map[string]interface{}{"type": "string"},
		"description": "Plain environment variables, at most 100. Everyone who can read the app sees the values: no credentials."}
	userProp := map[string]interface{}{"type": "string", "description": "The image's user to run as, by name or number, such as node. Omit for the image's own; beside other components none runs as root, and Orbit picks a user where the image says root."}
	stopSignalProp := map[string]interface{}{"type": "string", "description": "The signal that asks it to stop: SIGTERM (default), SIGINT, SIGQUIT, SIGHUP, SIGUSR1, SIGUSR2 or SIGWINCH."}

	folderObj := map[string]interface{}{
		"name": map[string]interface{}{"type": "string", "description": "1 to 31 lowercase letters, digits and hyphens, starting with a letter. It names the data, so keep it the same across deploys."},
		"path": map[string]interface{}{"type": "string", "description": "Absolute path in the app, reached without symbolic links. Refused: /, /proc, /sys, /dev, /run, /.orbit, system folders such as /etc and /usr themselves, and folders inside one another."},
	}
	foldersProp := func(description string) map[string]interface{} {
		return map[string]interface{}{"type": "array", "maxItems": 16, "items": obj(folderObj, "name", "path"), "description": description}
	}

	secretNamesProp := map[string]interface{}{"type": "array", "items": str, "description": "Secret env var names (^[A-Z][A-Z0-9_]{0,63}$) required before startup. Names only, never values."}
	component := map[string]interface{}{
		"name":            map[string]interface{}{"type": "string", "description": "1 to 31 lowercase letters, digits and hyphens, starting with a letter. The other components reach it by this name. It keeps its data and secrets, so keep it the same across deploys."},
		"preset":          map[string]interface{}{"type": "string", "enum": []string{"postgres"}, "description": "A database Orbit sets up. Give only the name beside it."},
		"from":            fromProp,
		"command":         map[string]interface{}{"type": "string", "description": "Shell command that starts it, in the image's working directory."},
		"port":            map[string]interface{}{"type": "integer", "description": "TCP port it listens on (1024-65535, other than 7421), different from every other component's."},
		"url":             map[string]interface{}{"type": "boolean", "description": "True for the one component behind the app's URL. Needed when several could have it; false on all of them for an app without a URL. It is settled when the app is created."},
		"environment":     environmentProp,
		"requiredSecrets": secretNamesProp,
		"folders":         foldersProp("The folders of this component a deploy keeps. No other component can read them."),
		"healthPath":      map[string]interface{}{"type": "string", "description": "Optional HTTP health check path starting with /. Omit for a TCP check."},
		"user":            userProp,
		"stopSignal":      stopSignalProp,
		"dependsOn":       map[string]interface{}{"type": "array", "items": str, "description": "Components that must be healthy before this one starts. Omit to start after the database, if there is one; only then does it get DATABASE_URL."},
	}
	changed := map[string]interface{}{"remove": map[string]interface{}{"type": "boolean", "description": "Take this component out of the app. Its folders stay on the disk, no longer mounted."}}
	for key, value := range component {
		changed[key] = value
	}
	componentsProp := func(properties map[string]interface{}, description string) map[string]interface{} {
		return map[string]interface{}{"type": "array", "maxItems": 16, "items": obj(properties, "name"), "description": description}
	}

	secretStatusObj := obj(map[string]interface{}{
		"component": str,
		"name":      str,
		"set":       map[string]interface{}{"type": "boolean"},
	}, "name", "set")
	componentView := obj(map[string]interface{}{
		"name": str, "preset": map[string]interface{}{"type": nullable("string")}, "hasUrl": map[string]interface{}{"type": "boolean"},
		"user": str, "port": map[string]interface{}{"type": "integer"}, "dependsOn": map[string]interface{}{"type": "array", "items": str},
		"environment": map[string]interface{}{"type": "object"},
		"secrets":     map[string]interface{}{"type": "array", "items": secretStatusObj, "description": "Names and set/missing only."},
		"setByOrbit":  map[string]interface{}{"type": "array", "items": str, "description": "Variables Orbit sets itself, such as DATABASE_URL."},
		"folders":     map[string]interface{}{"type": "array", "items": str},
		"notKept": map[string]interface{}{"type": "array", "description": "Folders the image declares that a deploy does not keep, each with the reason.",
			"items": obj(map[string]interface{}{"path": str, "reason": str}, "path", "reason")},
		"health": map[string]interface{}{"type": nullable("string")}, "healthDetail": map[string]interface{}{"type": nullable("string")},
	}, "name", "hasUrl", "port")

	serviceView := obj(map[string]interface{}{
		"id":                    str,
		"name":                  str,
		"purpose":               map[string]interface{}{"type": []string{"string", "null"}},
		"state":                 str,
		"url":                   map[string]interface{}{"type": []string{"string", "null"}},
		"port":                  map[string]interface{}{"type": "integer"},
		"visibility":            map[string]interface{}{"type": "string", "enum": []string{"owner", "public"}},
		"publicUntil":           map[string]interface{}{"type": []string{"string", "null"}},
		"pendingPublicApproval": map[string]interface{}{"type": "boolean"},
		"command":               str,
		"components":            map[string]interface{}{"type": "array", "items": componentView, "description": "Every program of the app."},
		"pendingChanges": map[string]interface{}{"type": "array", "description": "Variables and secrets changed since the app started: component, kind (environment or secret) and name. They take effect at its next start.",
			"items": obj(map[string]interface{}{"component": str, "kind": str, "name": str}, "component", "kind", "name")},
		"healthPath": map[string]interface{}{"type": []string{"string", "null"}},
		"cpuMillis":  map[string]interface{}{"type": "integer"},
		"memoryMiB":  map[string]interface{}{"type": "integer"},
		"diskGiB":    map[string]interface{}{"type": "integer"},
		"disk": map[string]interface{}{"type": []string{"object", "null"},
			"description": "The disk as last read: totalBytes, usedBytes, freeBytes, low (nearly full, and the owner is told), largestFolder and measuredAt. Null before the app has run."},
		"secrets": map[string]interface{}{"type": "array", "items": secretStatusObj, "description": "Write-only secret status (names and set/missing only; values are never returned)."},
		"failure": map[string]interface{}{"type": []string{"string", "null"}},
		"folders": map[string]interface{}{"type": "array", "description": "The folders a deploy keeps. mounted false: left out of a later deploy, its data still on the disk. fromImage: the image declares it, nobody listed it. usedBytes: how much of the disk it uses, null until known.",
			"items": obj(map[string]interface{}{"component": str, "name": str, "path": str, "mounted": map[string]interface{}{"type": "boolean"},
				"fromImage": map[string]interface{}{"type": "boolean"}, "usedBytes": map[string]interface{}{"type": nullable("integer")}}, "name", "path", "mounted")},
		"previousRelease":         map[string]interface{}{"type": []string{"object", "null"}, "description": "The version service_rollback returns to; null when none is kept."},
		"lastDeployFailure":       map[string]interface{}{"type": []string{"object", "null"}, "description": "Set when the last deploy failed and Orbit returned the version before it with its data: sequence, failure and at."},
		"publicApprovalRequestId": str,
	}, "id", "name", "state")

	logsOut := obj(map[string]interface{}{
		"startOffset":  map[string]interface{}{"type": "integer"},
		"nextOffset":   map[string]interface{}{"type": "integer"},
		"oldestOffset": map[string]interface{}{"type": "integer"},
		"endOffset":    map[string]interface{}{"type": "integer"},
		"truncated":    map[string]interface{}{"type": "boolean"},
		"hasMore":      map[string]interface{}{"type": "boolean"},
		"data":         str,
	}, "startOffset", "nextOffset", "oldestOffset", "endOffset", "truncated", "hasMore", "data")

	secretReqOut := obj(map[string]interface{}{
		"requestId": str,
		"state":     str,
		"serviceId": str,
		"names":     map[string]interface{}{"type": "array", "items": str},
		"secrets":   map[string]interface{}{"type": "array", "items": secretStatusObj},
	}, "requestId", "state", "serviceId", "names", "secrets")

	return []map[string]interface{}{
		{
			"name": "service_create",
			"description": "Create a persistent Orbit Cloud hosted service with its own HTTPS URL and single chrooted volume. " +
				"Always puts an owner confirmation card in front of the owner in every permission mode (standing compute cost); refused in Plan and Don't Ask. " +
				"Public visibility never activates directly — it files the Phase 1 owner confirmation card. " +
				"Required secrets start the service in AWAITING_SECRETS until provided via service_secret_request. " + serviceComponentsRule + " " + serviceEnvironmentRule + " " + serviceFoldersRule + " " + serviceDiskRule + " " + serviceBetaNotice,
			"inputSchema": obj(map[string]interface{}{
				"name":            map[string]interface{}{"type": "string", "description": "Unique service name for this account (1-63 characters)."},
				"purpose":         map[string]interface{}{"type": "string", "description": "Short sentence describing what this hosted service does."},
				"components":      componentsProp(component, "The app's programs, at most 8. Give either this, or from, command and port for an app that is one program."),
				"from":            fromProp,
				"command":         map[string]interface{}{"type": "string", "description": "Shell command supervised by orbit-sandbox-init inside the chroot."},
				"environment":     environmentProp,
				"user":            userProp,
				"stopSignal":      stopSignalProp,
				"port":            map[string]interface{}{"type": "integer", "description": "TCP port the service listens on (1024-65535, other than 7421)."},
				"cpu":             map[string]interface{}{"type": "number", "description": "CPU cores in steps of 0.25, from 0.25 (default) to 2. Memory (1 GiB per 0.25 core) follows cpu, and so does the disk (4 GiB per 0.25 core) unless diskGiB is given."},
				"diskGiB":         map[string]interface{}{"type": "integer", "description": "Size of the app's one disk in whole GiB, from 4. Omit for 4 GiB per 0.25 core. It can grow later and never shrink."},
				"healthPath":      map[string]interface{}{"type": "string", "description": "Optional HTTP health check path starting with / (e.g. /health). Omit for TCP readiness check."},
				"visibility":      map[string]interface{}{"type": "string", "enum": []string{"owner", "public"}, "description": "owner (default) or public (files an owner confirmation card; stays owner-only until confirmed)."},
				"publicMinutes":   map[string]interface{}{"type": "integer", "description": "Optional public grant lifetime in minutes when visibility is public (default 1440, max 10080)."},
				"requiredSecrets": secretNamesProp,
				"folders":         foldersProp("The folders the app keeps across deploys, beside those its image declares. Omit only for an app that writes nothing it needs again anywhere else."),
			}, "name"),
			"outputSchema": serviceView,
			"annotations":  map[string]interface{}{"readOnlyHint": false, "destructiveHint": false},
		},
		{
			"name": "service_deploy",
			"description": "Deploy a new release to an existing hosted service. The app stops, its volume is cloned, and the new release starts (503 + Retry-After meanwhile). " +
				"If the release does not become healthy within 5 minutes, Orbit returns the previous release and its data from the clone, and service_get shows why in lastDeployFailure. " +
				"In an app of several components name in `components` only those that change; each keeps every field you leave out, and the files and data of the others stay as they are. " +
				serviceEnvironmentRule + " " + serviceFoldersRule + " " +
				"Requires an owner confirmation card in Default and Accept Edits modes, runs directly in Auto and Bypass, and is refused in Plan and Don't Ask.",
			"inputSchema": obj(map[string]interface{}{
				"id":              idProp,
				"components":      componentsProp(changed, "The components that change, by name; one the app does not have yet is added and needs from, command and port, or a preset. environment, requiredSecrets, folders and dependsOn each replace the whole list."),
				"from":            fromProp,
				"environment":     environmentProp,
				"requiredSecrets": secretNamesProp,
				"user":            userProp,
				"stopSignal":      stopSignalProp,
				"command":         map[string]interface{}{"type": "string", "description": "Optional replacement start command; omit to keep the current command."},
				"healthPath":      map[string]interface{}{"type": "string", "description": "Optional replacement health check path starting with /; omit to keep current."},
				"folders": foldersProp("Replaces the list of folders the app keeps, and the folders the new image declares are added to it; omit to keep the current list. A folder listed for the first time takes the files the running release has there, or else the new release's own. " +
					"A folder left out is no longer mounted, and its data stays on the disk."),
			}, "id"),
			"outputSchema": serviceView,
			"annotations":  map[string]interface{}{"readOnlyHint": false, "destructiveHint": false},
		},
		{
			"name": "service_rollback",
			"description": "Return a hosted service to its previous version (previousRelease in service_get). It changes the code only, with the environment variables of that version: the app keeps the data and the secrets it has now, and nothing written since the last deploy is undone. " +
				"Refused when no previous version is kept. " +
				"Requires an owner confirmation card in Default and Accept Edits modes, runs directly in Auto and Bypass, and is refused in Plan and Don't Ask.",
			"inputSchema":  obj(map[string]interface{}{"id": idProp}, "id"),
			"outputSchema": serviceView,
			"annotations":  map[string]interface{}{"readOnlyHint": false, "destructiveHint": false},
		},
		{
			"name":         "service_list",
			"description":  "List this account's hosted services with state, URL, visibility, and write-only secret names (set/missing only; never values). Read-only.",
			"inputSchema":  obj(map[string]interface{}{}),
			"outputSchema": obj(map[string]interface{}{"services": map[string]interface{}{"type": "array", "items": serviceView}}, "services"),
			"annotations":  map[string]interface{}{"readOnlyHint": true, "idempotentHint": true},
		},
		{
			"name":         "service_get",
			"description":  "Read one hosted service's state, URL, visibility, and write-only secret names (set/missing only; never values). Read-only.",
			"inputSchema":  obj(map[string]interface{}{"id": idProp}, "id"),
			"outputSchema": serviceView,
			"annotations":  map[string]interface{}{"readOnlyHint": true, "idempotentHint": true},
		},
		{
			"name": "service_logs",
			"description": "Read bounded, secret-redacted stdout/stderr logs from a hosted service's rotated ring buffer. " +
				"There is no exec or cp into a hosted service; use service_logs to inspect runtime output. Read-only.",
			"inputSchema": obj(map[string]interface{}{
				"id":        idProp,
				"component": map[string]interface{}{"type": "string", "description": "Which component's log. Omit for the one with the URL."},
				"tail":      map[string]interface{}{"type": "integer", "description": "Number of trailing lines to read (default 200, max 10000). Mutually exclusive with offset and tailBytes."},
				"offset":    map[string]interface{}{"type": "integer", "description": "Monotonic byte offset to read forward from. Mutually exclusive with tail and tailBytes."},
				"tailBytes": map[string]interface{}{"type": "integer", "description": "Number of trailing bytes to read. Mutually exclusive with tail and offset."},
				"limit":     map[string]interface{}{"type": "integer", "description": "Maximum bytes to return (default 65536, capped at 262144)."},
			}, "id"),
			"outputSchema": logsOut,
			"annotations":  map[string]interface{}{"readOnlyHint": true, "idempotentHint": true},
		},
		{
			"name": "service_restart",
			"description": "Restart a hosted service on a fresh Pod (reloading current secrets from ManagedServiceSecret into supervisor RAM). All of its components restart, and its pendingChanges take effect. " +
				"Requires an owner confirmation card in Default and Accept Edits modes, runs directly in Auto and Bypass, and is refused in Plan and Don't Ask.",
			"inputSchema":  obj(map[string]interface{}{"id": idProp}, "id"),
			"outputSchema": serviceView,
			"annotations":  map[string]interface{}{"readOnlyHint": false, "idempotentHint": true},
		},
		{
			"name": "service_stop",
			"description": "Stop a hosted service (ending compute metering while preserving its volume and secrets). " +
				"Requires an owner confirmation card in Default and Accept Edits modes, runs directly in Auto and Bypass, and is refused in Plan and Don't Ask.",
			"inputSchema":  obj(map[string]interface{}{"id": idProp}, "id"),
			"outputSchema": serviceView,
			"annotations":  map[string]interface{}{"readOnlyHint": false, "idempotentHint": true},
		},
		{
			"name": "service_start",
			"description": "Start a stopped, failed, or crash-looped hosted service using its existing volume and secrets. " +
				"Requires an owner confirmation card in Default and Accept Edits modes, runs directly in Auto and Bypass, and is refused in Plan and Don't Ask.",
			"inputSchema":  obj(map[string]interface{}{"id": idProp}, "id"),
			"outputSchema": serviceView,
			"annotations":  map[string]interface{}{"readOnlyHint": false, "idempotentHint": true},
		},
		{
			"name": "service_grow_disk",
			"description": "Make a hosted service's disk larger and restart the app, which then sees the new size. Its data stays. A disk can never shrink. " +
				"service_get shows how full the disk is and which folder uses the most of it; the owner is told before it is full. " +
				"The copy each deploy and backup makes grows too, so the cluster needs room for the added size and one copy of the new size; without it, or above the administrator's limit, nothing is changed and the owner is not asked. " +
				"Always puts an owner confirmation card in front of the owner in every permission mode; refused in Plan and Don't Ask.",
			"inputSchema": obj(map[string]interface{}{
				"id":      idProp,
				"diskGiB": map[string]interface{}{"type": "integer", "description": "The size the disk is to have, in whole GiB: the total, not what is added."},
			}, "id", "diskGiB"),
			"outputSchema": serviceView,
			"annotations":  map[string]interface{}{"readOnlyHint": false, "destructiveHint": false},
		},
		{
			"name": "service_delete",
			"description": "Permanently delete a hosted service, its storage volume with the data in every folder it keeps, its route, and all stored secrets. " +
				"Always puts an owner confirmation card in front of the owner in every permission mode; refused in Plan and Don't Ask.",
			"inputSchema":  obj(map[string]interface{}{"id": idProp}, "id"),
			"outputSchema": serviceView,
			"annotations":  map[string]interface{}{"readOnlyHint": false, "destructiveHint": true},
		},
		{
			"name": "service_secret_request",
			"description": "File a write-only SECRET owner card asking the owner to enter secret values for a hosted service. " +
				"Values are stored encrypted in ManagedServiceSecret and injected only into supervisor RAM; agents see names and set/missing status only. " +
				"Refused in Plan and Don't Ask.",
			"inputSchema": obj(map[string]interface{}{
				"id":        idProp,
				"names":     map[string]interface{}{"type": "array", "items": str, "description": "1 to 8 secret env var names (^[A-Z][A-Z0-9_]{0,63}$). Names only, never values."},
				"component": map[string]interface{}{"type": "string", "description": "The component that gets them, and no other. Omit for the one with the URL."},
				"why":       map[string]interface{}{"type": "string", "description": "Why the service needs these secrets, shown on the owner's card."},
			}, "id", "names", "why"),
			"outputSchema": secretReqOut,
			"annotations":  map[string]interface{}{"readOnlyHint": false, "destructiveHint": false},
		},
	}
}

// callServiceTool runs one hosted service tool for the session this server runs in.
func (s *mcpServer) callServiceTool(name string, args map[string]interface{}) (map[string]interface{}, bool) {
	if !serviceToolNames[name] {
		return nil, false
	}
	if !s.servicesOn {
		return toolResult(servicesOffMessage, true), true
	}
	data, declined, err := runServiceTool(s.t, s.sessionID, name, args)
	if err != nil {
		return toolResult(err.Error(), true), true
	}
	if declined != "" {
		return toolResult(declined, false), true
	}
	rawText, _ := json.MarshalIndent(data, "", "  ")
	text := string(rawText)
	if name == "service_create" && servicePendingPublicApproval(data) {
		text += "\n\nThe owner must confirm the public-access card in Orbit before this service becomes public; until then, its URL is owner-only."
	}
	return toolResultWithData(text, data, false), true
}

func servicePendingPublicApproval(data interface{}) bool {
	top, _ := data.(map[string]interface{})
	pending, _ := top["pendingPublicApproval"].(bool)
	return pending
}

// runServiceTool executes one hosted service tool against /runner/services, enforcing the owner-card
// flows shared by MCP and `orbit service` CLI.
func runServiceTool(t *Transport, sessionID, name string, args map[string]interface{}) (data interface{}, declined string, err error) {
	sessionID = strings.TrimSpace(sessionID)
	headers := sessionHeader(sessionID)
	if sessionID == "" {
		headers = nil
	}

	pick := func(keys ...string) map[string]interface{} {
		out := map[string]interface{}{}
		for _, k := range keys {
			if v, ok := args[k]; ok && v != nil {
				out[k] = v
			}
		}
		return out
	}

	id := strings.TrimSpace(getString(args, "id"))
	if name != "service_create" && name != "service_list" && id == "" {
		return nil, "", fmt.Errorf("%s needs the service's id", name)
	}

	base := "/runner/services"
	switch name {
	case "service_list":
		var list []interface{}
		if err := t.doHeaders(nil, "GET", base, nil, &list, taskOpTimeout, headers); err != nil {
			return nil, "", formatServiceError(err)
		}
		if list == nil {
			list = []interface{}{}
		}
		return map[string]interface{}{"services": list}, "", nil

	case "service_get":
		var out map[string]interface{}
		if err := t.doHeaders(nil, "GET", base+"/"+url.PathEscape(id), nil, &out, taskOpTimeout, headers); err != nil {
			return nil, "", formatServiceError(err)
		}
		return out, "", nil

	case "service_logs":
		q := url.Values{}
		if component := strings.TrimSpace(getString(args, "component")); component != "" {
			q.Set("component", component)
		}
		for _, key := range []string{"offset", "tail", "tailBytes", "limit"} {
			if v, ok := args[key]; ok && v != nil {
				n, err := parseServiceIntValue(name, key, v)
				if err != nil {
					return nil, "", err
				}
				q.Set(key, strconv.Itoa(n))
			}
		}
		path := base + "/" + url.PathEscape(id) + "/logs"
		if encoded := q.Encode(); encoded != "" {
			path += "?" + encoded
		}
		var out map[string]interface{}
		if err := t.doHeaders(nil, "GET", path, nil, &out, taskOpTimeout, headers); err != nil {
			return nil, "", formatServiceError(err)
		}
		return out, "", nil

	case "service_secret_request":
		body := pick("names", "why", "component")
		if len(body) == 0 {
			return nil, "", errors.New("service_secret_request needs names and why")
		}
		var out map[string]interface{}
		if err := t.doHeaders(nil, "POST", base+"/"+url.PathEscape(id)+"/secret-requests", body, &out, taskOpTimeout, headers); err != nil {
			return nil, "", formatServiceError(err)
		}
		return out, "", nil

	case "service_create":
		if sessionID == "" {
			return nil, "", errors.New("service_create requires an owner confirmation card in a live Orbit session (ORBIT_SESSION_ID is unset); nothing was created")
		}
		body := pick("name", "purpose", "components", "from", "command", "port", "cpu", "diskGiB", "healthPath", "visibility", "publicMinutes", "requiredSecrets", "folders", "environment", "user", "stopSignal")
		dec, err := askCreateCard(t, sessionID, serviceCreateApprovalToolName, body, nil)
		if err != nil {
			return nil, "", formatServiceError(err)
		}
		if dec == nil || dec.Status != "ALLOWED" {
			return nil, declinedCardRefusal(serviceCreateApprovalToolName, "creating this hosted service", dec), nil
		}
		body["approvalId"] = dec.ID
		var out map[string]interface{}
		if err := t.doHeaders(nil, "POST", base, body, &out, taskOpTimeout, headers); err != nil {
			return nil, "", formatServiceError(err)
		}
		return out, "", nil

	case "service_grow_disk":
		if sessionID == "" {
			return nil, "", errors.New("service_grow_disk requires an owner confirmation card in a live Orbit session (ORBIT_SESSION_ID is unset); nothing was changed")
		}
		if args["diskGiB"] == nil {
			return nil, "", errors.New("service_grow_disk needs diskGiB, the size the disk is to have")
		}
		diskGiB, err := parseServiceIntValue(name, "diskGiB", args["diskGiB"])
		if err != nil {
			return nil, "", err
		}
		dec, err := askCreateCard(t, sessionID, serviceGrowDiskApprovalToolName, map[string]interface{}{"serviceId": id, "diskGiB": diskGiB}, nil)
		if err != nil {
			return nil, "", formatServiceError(err)
		}
		if dec == nil || dec.Status != "ALLOWED" {
			return nil, declinedCardRefusal(serviceGrowDiskApprovalToolName, "growing this hosted service's disk", dec), nil
		}
		var out map[string]interface{}
		body := map[string]interface{}{"diskGiB": diskGiB, "approvalId": dec.ID}
		if err := t.doHeaders(nil, "POST", base+"/"+url.PathEscape(id)+"/disk", body, &out, taskOpTimeout, headers); err != nil {
			return nil, "", formatServiceError(err)
		}
		return out, "", nil

	case "service_delete":
		if sessionID == "" {
			return nil, "", errors.New("service_delete requires an owner confirmation card in a live Orbit session (ORBIT_SESSION_ID is unset); nothing was deleted")
		}
		dec, err := askCreateCard(t, sessionID, serviceDeleteApprovalToolName, map[string]interface{}{"serviceId": id}, nil)
		if err != nil {
			return nil, "", formatServiceError(err)
		}
		if dec == nil || dec.Status != "ALLOWED" {
			return nil, declinedCardRefusal(serviceDeleteApprovalToolName, "deleting this hosted service", dec), nil
		}
		body := map[string]interface{}{"approvalId": dec.ID}
		var out map[string]interface{}
		if err := t.doHeaders(nil, "DELETE", base+"/"+url.PathEscape(id), body, &out, taskOpTimeout, headers); err != nil {
			return nil, "", formatServiceError(err)
		}
		return out, "", nil

	case "service_deploy", "service_rollback", "service_restart", "service_stop", "service_start":
		action := strings.TrimPrefix(name, "service_")
		approvalTool := map[string]string{
			"deploy":   serviceDeployApprovalToolName,
			"rollback": serviceRollbackApprovalToolName,
			"restart":  serviceRestartApprovalToolName,
			"stop":     serviceStopApprovalToolName,
			"start":    serviceStartApprovalToolName,
		}[action]
		body := map[string]interface{}{}
		cardInput := map[string]interface{}{"serviceId": id}
		if name == "service_deploy" {
			body = pick("components", "from", "command", "healthPath", "folders", "environment", "requiredSecrets", "user", "stopSignal")
			for k, v := range body {
				cardInput[k] = v
			}
		}
		path := base + "/" + url.PathEscape(id) + "/" + action
		var out map[string]interface{}
		err := t.doHeaders(nil, "POST", path, body, &out, taskOpTimeout, headers)
		if err == nil {
			return out, "", nil
		}
		var httpErr *transportHTTPError
		if !errors.As(err, &httpErr) || httpErr.statusCode != http.StatusForbidden || httpErr.code() != "SERVICE_APPROVAL_REQUIRED" || sessionID == "" {
			return nil, "", formatServiceError(err)
		}
		dec, cardErr := askCreateCard(t, sessionID, approvalTool, cardInput, nil)
		if cardErr != nil {
			return nil, "", formatServiceError(cardErr)
		}
		if dec == nil || dec.Status != "ALLOWED" {
			return nil, declinedCardRefusal(approvalTool, "hosted service "+action, dec), nil
		}
		body["approvalId"] = dec.ID
		if err := t.doHeaders(nil, "POST", path, body, &out, taskOpTimeout, headers); err != nil {
			return nil, "", formatServiceError(err)
		}
		return out, "", nil

	default:
		return nil, "", fmt.Errorf("unknown service tool: %s", name)
	}
}

func formatServiceError(err error) error {
	var httpErr *transportHTTPError
	if errors.As(err, &httpErr) && httpErr.statusCode == http.StatusNotFound && strings.Contains(httpErr.body, "Cannot ") {
		return errors.New(servicesOffMessage)
	}
	return err
}

func parseServiceIntValue(tool, key string, raw interface{}) (int, error) {
	switch v := raw.(type) {
	case int:
		return v, nil
	case int64:
		return int(v), nil
	case float64:
		if v != float64(int(v)) {
			return 0, fmt.Errorf("%s: %s must be an integer", tool, key)
		}
		return int(v), nil
	case string:
		n, err := strconv.Atoi(strings.TrimSpace(v))
		if err != nil {
			return 0, fmt.Errorf("%s: %s must be an integer", tool, key)
		}
		return n, nil
	default:
		return 0, fmt.Errorf("%s: %s must be an integer", tool, key)
	}
}
