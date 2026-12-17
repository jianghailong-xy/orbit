package main

// modeRefusal is what an agent is told when the session's permission mode refused a call on its own,
// without asking anyone: which mode refused, why, and that no person was involved. The engines' own
// words for a refusal ("User rejected", "user denied permission") read as a person's answer, so an
// agent that saw only those would report that the owner said no.
func modeRefusal(modeLabel, tool string) string {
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
	return "Not run: this session's permission mode is " + modeLabel + ", " + why + ". No person refused it. " +
		"Carry on without it, and say in your reply what you would have run and why."
}
