package main

import (
	"encoding/json"
	"errors"
	"fmt"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// project_request_start, and its CLI twin `orbit project request-start`: a project's coordinator
// asks the account owner to start the project once its plan is ready.
//
// The server checks the plan first (apiserver `project-start-request.ts`) and answers a plan that is
// not ready with 409 START_REQUEST_NOT_READY carrying EVERY finding, so a coordinator fixes it in one
// pass. What is here is the half of that which belongs to the runner: the request body, checked for
// shape before a round trip, and the findings rendered one per line — the raw body says the same
// things buried in one line of JSON, and the whole point of returning them all at once is that the
// reader can act on each.

// maxProjectConcurrentTasks is the server's own bound (`MAX_PROJECT_CONCURRENT_TASKS`).
const maxProjectConcurrentTasks = 100

// projectAlwaysAutomaticRequestSentence is what the server answers an `automatic: false` with
// (apiserver PROJECT_ALWAYS_AUTOMATIC_REQUEST_MESSAGE, projects/project-always-automatic.ts). Said
// here word for word, so an old-shaped call is refused before the round trip with the sentence the
// server would have returned.
const projectAlwaysAutomaticRequestSentence = "Every project is Automatic now: its coordinator " +
	"decides when tasks are done, handles failed checks and merges a project branch into main. " +
	"Leave `automatic` out and send the request again: nothing was filed."

// startRequestFinding is one finding of the server's readiness check (@orbit/shared
// ProjectStartFinding).
type startRequestFinding struct {
	Severity       string `json:"severity"`
	Code           string `json:"code"`
	Message        string `json:"message"`
	RequiredAction string `json:"requiredAction"`
	Criterion      *struct {
		Key     string `json:"key"`
		Ordinal int    `json:"ordinal"`
		Text    string `json:"text"`
	} `json:"criterion"`
	Tasks []struct {
		TaskID string `json:"taskId"`
		Title  string `json:"title"`
	} `json:"tasks"`
}

// projectStartRequestBody is the request, from the tool's arguments: every setting the start card
// asks about, and why. Refused here for a shape the server would only refuse, so a typo costs no
// round trip; what the plan itself lacks is the server's to say.
func projectStartRequestBody(args map[string]interface{}) (map[string]interface{}, error) {
	line := strings.TrimSpace(getString(args, "line"))
	if line != "" && line != "PROJECT_BRANCH" && line != "MAIN" {
		return nil, errors.New("line must be PROJECT_BRANCH (tasks land on the project's own branch " +
			"first) or MAIN (directly into main); leave it out to start with no line")
	}
	// `automatic` is retired: every project is Automatic, so the request never carries it. An
	// old-shaped call still gets the server's own answer — a false is refused here, before the round
	// trip, with the same sentence the server's 409 PROJECT_ALWAYS_AUTOMATIC would return.
	if raw, present := args["automatic"]; present && raw != nil {
		value, ok := raw.(bool)
		if !ok {
			return nil, errors.New("automatic is retired — every project is Automatic; leave it out " +
				"and send the request again")
		}
		if !value {
			return nil, errors.New(projectAlwaysAutomaticRequestSentence)
		}
	}
	maxConcurrent, err := getBoundedOptionalNumber(args, "maxConcurrentTasks", maxProjectConcurrentTasks)
	if err != nil {
		return nil, err
	}
	if maxConcurrent == 0 {
		return nil, fmt.Errorf("maxConcurrentTasks is required: how many of its tasks may run at once, "+
			"1 to %d", maxProjectConcurrentTasks)
	}
	why := strings.TrimSpace(getString(args, "why"))
	if why == "" {
		return nil, errors.New("why is required: one sentence on why the plan is ready, shown to the " +
			"owner on the card")
	}
	body := map[string]interface{}{
		"maxConcurrentTasks": maxConcurrent,
		"why":                why,
	}
	if line != "" {
		body["line"] = line
	}
	if branch := strings.TrimSpace(getString(args, "projectBranchName")); branch != "" {
		if line == "MAIN" {
			return nil, errors.New("projectBranchName names a project branch, and a project that " +
				"lands directly into main has none")
		}
		body["projectBranchName"] = branch
	}
	// The main branch is a suggestion with either line, sent as given: whether it names a branch is
	// the server's to say.
	if upstream := strings.TrimSpace(getString(args, "upstreamRef")); upstream != "" {
		body["upstreamRef"] = upstream
	}
	if check := strings.TrimSpace(getString(args, "mergeCheckCommand")); check != "" {
		body["mergeCheckCommand"] = check
	}
	// The check's budget travels with the command and is named on its own when it is: the owner's
	// card opens on what is sent and may change either before pressing Start. Left out it is not
	// named, and the start then leaves the project's own budget as it stands.
	if raw, present := args["mergeCheckTimeoutSeconds"]; present && raw != nil {
		seconds, err := positiveSeconds(raw, "mergeCheckTimeoutSeconds")
		if err != nil {
			return nil, err
		}
		body["mergeCheckTimeoutSeconds"] = seconds
	}
	if raw, present := args["landingCheckCommand"]; present {
		if raw != nil {
			command, ok := raw.(string)
			if !ok {
				return nil, errors.New("landingCheckCommand must be a string or null")
			}
			body["landingCheckCommand"] = strings.TrimSpace(command)
		} else {
			body["landingCheckCommand"] = nil
		}
	}
	if raw, present := args["landingPolicy"]; present && raw != nil {
		policy, err := projectStartLandingPolicy(raw)
		if err != nil {
			return nil, err
		}
		body["landingPolicy"] = policy
	}
	if raw, present := args["landingCheckTimeoutSeconds"]; present {
		if raw == nil {
			body["landingCheckTimeoutSeconds"] = nil
		} else {
			seconds, err := positiveSeconds(raw, "landingCheckTimeoutSeconds")
			if err != nil {
				return nil, err
			}
			body["landingCheckTimeoutSeconds"] = seconds
		}
	}
	return body, nil
}

// The server's bounds on a landing policy (apiserver `validateLandingPolicyInput`,
// projects/project-landing-policy.ts, and @orbit/shared MAX_LANDING_POLICY_TEXT).
const (
	maxLandingPolicyText   = 16_000
	maxLandingGuardrails   = 20
	maxGuardrailName       = 120
	maxGuardrailCommand    = 4_000
	maxGuardrailWorkingDir = 256
	// maxLandingStepTimeoutSeconds is the most a guardrail's timeoutSeconds may be: the runner's own 3-hour ceiling.
	maxLandingStepTimeoutSeconds = int(landingStepHardWallCeiling / time.Second)
)

var landingPolicyBranchRef = regexp.MustCompile(`^refs/heads/[^\s~^:?*[\]\\]+$`)

// projectStartLandingPolicy checks the landing policy a coordinator suggests at Start the way the
// server's `validateLandingPolicyInput` does, and returns it as the server stores it: trimmed, and
// with only the fields the server reads. A policy with no words is refused here even though the
// server would keep one — a blank ruler suggested to the owner is a mistake, not a choice.
func projectStartLandingPolicy(raw interface{}) (map[string]interface{}, error) {
	// Models routinely send an object as its JSON text, so a string holding one counts too.
	if text, ok := raw.(string); ok {
		var parsed map[string]interface{}
		if json.Unmarshal([]byte(text), &parsed) != nil {
			return nil, errors.New("landingPolicy must be an object: {policyText, authority?, hardGuardrails?, upstreamRef?}")
		}
		raw = parsed
	}
	in, ok := raw.(map[string]interface{})
	if !ok || in == nil {
		return nil, errors.New("landingPolicy must be an object: {policyText, authority?, hardGuardrails?, upstreamRef?}")
	}
	text, _ := in["policyText"].(string)
	text = strings.TrimSpace(text)
	if text == "" {
		return nil, errors.New("landingPolicy.policyText is required: the plain-English policy that " +
			"says what has to be verified before work lands, for the owner to review and seal at Start")
	}
	if len([]rune(text)) > maxLandingPolicyText {
		return nil, fmt.Errorf("landingPolicy.policyText is at most %d characters", maxLandingPolicyText)
	}
	out := map[string]interface{}{"policyText": text}
	if value, present := in["authority"]; present && value != nil {
		authority, _ := value.(string)
		if authority != "AUTOMATIC" && authority != "ASK_OWNER" {
			return nil, errors.New("landingPolicy.authority must be AUTOMATIC (land when the policy " +
				"passes) or ASK_OWNER (ask the owner before merging); leave it out for ASK_OWNER")
		}
		out["authority"] = authority
	}
	if value, present := in["upstreamRef"]; present && value != nil {
		ref, _ := value.(string)
		ref = strings.TrimSpace(ref)
		if !landingPolicyBranchRef.MatchString(ref) {
			return nil, errors.New("landingPolicy.upstreamRef must be a full branch ref such as refs/heads/main")
		}
		out["upstreamRef"] = ref
	}
	if value, present := in["hardGuardrails"]; present && value != nil {
		guardrails, err := landingPolicyGuardrails(value)
		if err != nil {
			return nil, err
		}
		out["hardGuardrails"] = guardrails
	}
	return out, nil
}

// landingPolicyGuardrails checks hard guardrails as the server's `validateHardGuardrails` does.
func landingPolicyGuardrails(raw interface{}) ([]interface{}, error) {
	list, ok := raw.([]interface{})
	if !ok {
		return nil, errors.New("landingPolicy.hardGuardrails must be an array")
	}
	if len(list) > maxLandingGuardrails {
		return nil, fmt.Errorf("landingPolicy.hardGuardrails may contain at most %d entries", maxLandingGuardrails)
	}
	out := make([]interface{}, 0, len(list))
	for i, entry := range list {
		item, ok := entry.(map[string]interface{})
		if !ok || item == nil {
			return nil, fmt.Errorf("landingPolicy.hardGuardrails[%d] must be an object", i)
		}
		switch item["kind"] {
		case "REQUIRE_GITHUB_PR":
			out = append(out, map[string]interface{}{"kind": "REQUIRE_GITHUB_PR"})
		case "SHELL":
			name, _ := item["name"].(string)
			command, _ := item["command"].(string)
			name, command = strings.TrimSpace(name), strings.TrimSpace(command)
			if name == "" || len([]rune(name)) > maxGuardrailName {
				return nil, fmt.Errorf("landingPolicy.hardGuardrails[%d].name must be a non-empty string "+
					"of at most %d characters", i, maxGuardrailName)
			}
			if command == "" || len([]rune(command)) > maxGuardrailCommand {
				return nil, fmt.Errorf("landingPolicy.hardGuardrails[%d].command must be a non-empty "+
					"string of at most %d characters", i, maxGuardrailCommand)
			}
			guardrail := map[string]interface{}{"kind": "SHELL", "name": name, "command": command}
			if value, present := item["cwd"]; present && value != nil {
				cwd, isString := value.(string)
				cwd = strings.TrimSpace(cwd)
				if !isString || len([]rune(cwd)) > maxGuardrailWorkingDir || strings.HasPrefix(cwd, "/") ||
					containsDotDot(cwd) {
					return nil, fmt.Errorf("landingPolicy.hardGuardrails[%d].cwd must be a relative path "+
						"without '..'", i)
				}
				if cwd != "" {
					guardrail["cwd"] = cwd
				}
			}
			if value, present := item["expectedExitCode"]; present && value != nil {
				code, isNumber := value.(float64)
				if !isNumber || code != float64(int(code)) || code < 0 || code > 255 {
					return nil, fmt.Errorf("landingPolicy.hardGuardrails[%d].expectedExitCode must be "+
						"an integer between 0 and 255", i)
				}
				guardrail["expectedExitCode"] = int(code)
			}
			if value, present := item["timeoutSeconds"]; present && value != nil {
				seconds, isNumber := value.(float64)
				if !isNumber || seconds != float64(int(seconds)) || seconds < 1 || seconds > float64(maxLandingStepTimeoutSeconds) {
					return nil, fmt.Errorf("landingPolicy.hardGuardrails[%d].timeoutSeconds must be a whole number "+
						"of seconds from 1 to %d", i, maxLandingStepTimeoutSeconds)
				}
				guardrail["timeoutSeconds"] = int(seconds)
			}
			out = append(out, guardrail)
		default:
			return nil, fmt.Errorf("landingPolicy.hardGuardrails[%d].kind must be SHELL or REQUIRE_GITHUB_PR", i)
		}
	}
	return out, nil
}

func containsDotDot(path string) bool {
	for _, part := range strings.Split(path, "/") {
		if part == ".." {
			return true
		}
	}
	return false
}

// positiveSeconds reads a whole number of seconds a caller named: 1 or more, however many. A
// value whose shape the server would only refuse is refused here, so a typo costs no round trip.
func positiveSeconds(raw interface{}, key string) (int, error) {
	bad := fmt.Errorf("%s must be a positive whole number of seconds (how long the check may run "+
		"before the landing is stopped); leave it out for the one-hour default", key)
	switch value := raw.(type) {
	case float64:
		if value < 1 || value != float64(int(value)) {
			return 0, bad
		}
		return int(value), nil
	case int:
		if value < 1 {
			return 0, bad
		}
		return value, nil
	case string:
		// Models routinely send numbers quoted, so a numeric string counts too.
		parsed, err := strconv.Atoi(strings.TrimSpace(value))
		if err != nil || parsed < 1 {
			return 0, bad
		}
		return parsed, nil
	}
	return 0, bad
}

// formatStartFindings renders findings one per line: the code and what it found, what it is about,
// and what to do.
func formatStartFindings(findings []startRequestFinding) string {
	var b strings.Builder
	for _, finding := range findings {
		fmt.Fprintf(&b, "- %s: %s\n", finding.Code, finding.Message)
		if finding.Criterion != nil {
			fmt.Fprintf(&b, "  criterion %d (%s): %s\n",
				finding.Criterion.Ordinal, finding.Criterion.Key, finding.Criterion.Text)
		}
		for _, task := range finding.Tasks {
			fmt.Fprintf(&b, "  task %s: %s\n", task.TaskID, task.Title)
		}
		if finding.RequiredAction != "" {
			fmt.Fprintf(&b, "  do: %s\n", finding.RequiredAction)
		}
	}
	return b.String()
}

// splitStartFindings separates what refuses from what only warns, each in the server's order.
func splitStartFindings(findings []startRequestFinding) (refusals, warnings []startRequestFinding) {
	for _, finding := range findings {
		if finding.Severity == "REFUSE" {
			refusals = append(refusals, finding)
		} else {
			warnings = append(warnings, finding)
		}
	}
	return refusals, warnings
}

// projectStartRequestFiled says what a filed request means for the caller, then the request itself.
func projectStartRequestFiled(raw json.RawMessage) string {
	var filed struct {
		ItemID      string                `json:"itemId"`
		AlreadyOpen bool                  `json:"alreadyOpen"`
		Warnings    []startRequestFinding `json:"warnings"`
	}
	_ = json.Unmarshal(raw, &filed)
	var b strings.Builder
	if filed.AlreadyOpen {
		fmt.Fprintf(&b, "This request is already open (%s) — the same settings and reason, about the "+
			"same plan — so nothing new was filed.\n", filed.ItemID)
	} else {
		fmt.Fprintf(&b, "The start request is with the account owner (%s). They see a \"Start this "+
			"project?\" card with your settings as suggestions, may change any of them, and press Start; "+
			"nothing is waiting on this call.\n", filed.ItemID)
	}
	b.WriteString("You are told when the project starts (\"From Orbit · project started\"); until then " +
		"task_start is refused for its tasks. Changing the plan — its tasks, their dependencies or the " +
		"criteria — voids this request: ask again once the plan is ready again.\n")
	if len(filed.Warnings) > 0 {
		b.WriteString("Check these before the owner presses Start — they are for you, and the owner's " +
			"card does not show them:\n")
		b.WriteString(formatStartFindings(filed.Warnings))
	}
	return b.String() + prettyJSON(raw)
}

// projectStartRequestRefusal renders a refusal: a plan that is not ready as the list of what to fix,
// and anything else as the transport says it.
func projectStartRequestRefusal(err error) string {
	var httpErr *transportHTTPError
	if !errors.As(err, &httpErr) || httpErr.code() != "START_REQUEST_NOT_READY" {
		return "request start failed: " + err.Error()
	}
	var body struct {
		Findings []startRequestFinding `json:"findings"`
	}
	if json.Unmarshal([]byte(httpErr.body), &body) != nil || len(body.Findings) == 0 {
		return "request start failed: " + err.Error()
	}
	refusals, warnings := splitStartFindings(body.Findings)
	var b strings.Builder
	b.WriteString("The plan is not ready to start, and nothing was filed (START_REQUEST_NOT_READY). " +
		"Fix each of these, then call project_request_start again:\n")
	b.WriteString(formatStartFindings(refusals))
	if len(warnings) > 0 {
		b.WriteString("And these would not refuse it; they are for you, and the owner's card does not " +
			"show them:\n")
		b.WriteString(formatStartFindings(warnings))
	}
	return strings.TrimRight(b.String(), "\n")
}
