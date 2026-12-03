package main

import (
	"encoding/json"
	"errors"
	"strings"
)

// model_tier_list and model_tier_add (docs/model-tier-table-design.md §7.1): the read and the one write a session has
// on the server's model tier table, for the daily new-model schedule, since Admin's routes take no token. The server
// refuses both unless the session's owner is an admin. The add puts one unmeasured row at the end of the table;
// nothing here changes, deletes or reorders a row.

const (
	modelTierListTool = "model_tier_list"
	modelTierAddTool  = "model_tier_add"
)

const modelTierListDescription = "Read this server's model tier table (Admin → Model tiers), for checking which models " +
	"already have or inherit a row before model_tier_add: add only a model that has no row and does not inherit one. " +
	"`rows` are the table in order, each with its name, ids, tiers (size to effort), measuredOn, addedBy and sourceUrl. " +
	"`onServer` is each model id offered now, with who offers it (offeredBy) and the row it gets (row, null for none); " +
	"inherited true means it has no row of its own and uses an earlier version's. Reads only. Refused unless this " +
	"session's owner is an admin of the server."

const modelTierAddDescription = "Add a newly released model, found by research, to this server's model tier table " +
	"(Admin → Model tiers), which routing picks models for each task size from. It only adds one row, at the end of " +
	"the table (chosen last within a size), recorded as added by a schedule, not measured, with your sourceUrl; it " +
	"cannot change, delete or reorder a row. Refused unless this session's owner is an admin of the server, and " +
	"refused when one of the ids is already in a row, naming that row: do not add that model under another spelling."

func modelTierToolDescriptors(obj func(map[string]interface{}, ...string) map[string]interface{}) []map[string]interface{} {
	effort := map[string]interface{}{"type": "string", "enum": []string{"minimal", "low", "medium", "high", "xhigh", "max"}}
	return []map[string]interface{}{{
		"name":        modelTierListTool,
		"description": modelTierListDescription,
		"inputSchema": obj(map[string]interface{}{}),
	}, {
		"name":        modelTierAddTool,
		"description": modelTierAddDescription,
		"inputSchema": obj(map[string]interface{}{
			"name": map[string]interface{}{"type": "string", "minLength": 1, "maxLength": 200, "description": "The model's name for people, such as \"Kimi K3\"."},
			"ids": map[string]interface{}{
				"type": "array", "minItems": 1, "maxItems": 20,
				"items":       map[string]interface{}{"type": "string", "minLength": 1, "maxLength": 200},
				"description": "Every spelling of this model's id on any engine or key, such as [\"kimi-k3\", \"kimi-code/k3\"].",
			},
			"tiers": map[string]interface{}{
				"type": "object",
				"properties":  map[string]interface{}{"S": effort, "M": effort, "L": effort, "XL": effort},
				"description": "Each size the model serves, with the effort that size asks for, such as {\"L\": \"high\", \"XL\": \"max\"}.",
			},
			"sourceUrl": map[string]interface{}{"type": "string", "minLength": 1, "maxLength": 2000, "description": "The http(s) address where you read of the model."},
		}, "name", "ids", "tiers", "sourceUrl"),
	}}
}

// callModelTierTool runs a model tier tool for the session this server runs in, and reports whether it handled the name.
func (s *mcpServer) callModelTierTool(name string, args map[string]interface{}) (map[string]interface{}, bool) {
	var raw json.RawMessage
	var err error
	switch name {
	case modelTierListTool:
		raw, err = listModelTiers(s.t, strings.TrimSpace(s.sessionID))
	case modelTierAddTool:
		raw, err = addModelTier(s.t, strings.TrimSpace(s.sessionID), args)
	default:
		return nil, false
	}
	if err != nil {
		return toolResult(name+" failed: "+err.Error(), true), true
	}
	return toolResult(prettyJSON(raw), false), true
}

var errModelTierNoSession = errors.New("it acts for the session it runs in, and there is no Orbit session here (ORBIT_SESSION_ID)")

func listModelTiers(t *Transport, sessionID string) (json.RawMessage, error) {
	if sessionID == "" {
		return nil, errModelTierNoSession
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "GET", "/runner/model-tiers", nil, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}

func addModelTier(t *Transport, sessionID string, args map[string]interface{}) (json.RawMessage, error) {
	if sessionID == "" {
		return nil, errModelTierNoSession
	}
	body := map[string]interface{}{}
	for _, key := range []string{"name", "ids", "tiers", "sourceUrl"} {
		body[key] = args[key]
	}
	var out json.RawMessage
	err := t.doHeaders(nil, "POST", "/runner/model-tiers", body, &out, taskOpTimeout, sessionHeader(sessionID))
	return out, err
}
