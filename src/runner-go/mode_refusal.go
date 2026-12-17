package main

import "strings"

// modeRefusal is what an agent is told when the session's permission mode refused a call on its own,
// without asking anyone: which mode refused, why, and that no person was involved. The engines' own
// words for a refusal ("User rejected", "user denied permission") read as a person's answer, so an
// agent that saw only those would report that the owner said no.
func modeRefusal(modeLabel, tool string) string {
	return modeRefusalWhy(modeLabel, tool) + " Carry on without it, and say in your reply what you would have run and why."
}

// modeRefusalWhy is modeRefusal's statement alone: what refused the call, and that no person did.
func modeRefusalWhy(modeLabel, tool string) string {
	if tool == "" {
		tool = "this call"
	}
	why := "which refuses " + tool + " without asking anyone"
	switch modeLabel {
	case "Plan":
		why += ": Plan lets an agent read and plan, not run commands or change files"
	case "Don't Ask":
		why += ": Don't Ask runs only what is already allowed, and nothing allowed this"
	}
	return "Not run: this session's permission mode is " + modeLabel + ", " + why + ". No person refused it."
}

// modeRefusalNote goes ahead of each prompt in a mode that refuses without asking, on an engine whose own
// refusal names a user and cannot be told otherwise (engineSays, its words): it tells the agent that such a
// refusal is the mode's, in words it can quote. "" in a mode that does not refuse unasked.
func modeRefusalNote(modeLabel, engineSays string) string {
	if modeLabel != "Plan" && modeLabel != "Don't Ask" {
		return ""
	}
	return "<orbit-permission-mode>\nThis session's permission mode is " + modeLabel + ". When a tool call comes back refused " +
		"(your tools say " + engineSays + "), no person refused it: Orbit did, because of the mode. Do not retry it or make " +
		"it another way. In your reply, quote the refusal as: \"" + modeRefusalWhy(modeLabel, "the call") + "\"\n</orbit-permission-mode>"
}

// withModeRefusalNote puts note ahead of a prompt's text, or ahead of its other blocks when it has no text.
func withModeRefusalNote(blocks []map[string]interface{}, note string) []map[string]interface{} {
	if note == "" {
		return blocks
	}
	if len(blocks) > 0 && blocks[0]["type"] == "text" {
		first := map[string]interface{}{}
		for key, value := range blocks[0] {
			first[key] = value
		}
		first["text"] = strings.TrimSpace(note + "\n\n" + asString(first["text"]))
		return append([]map[string]interface{}{first}, blocks[1:]...)
	}
	return append([]map[string]interface{}{{"type": "text", "text": note}}, blocks...)
}
