package main

// The golden and mistake agents of the instruction-unit scenarios (agent_eval_scenarios_test.go, I1–I9): the golden
// agent does what each paragraph asks and passes every clause, which holds the control plane's routes and the graders'
// reading of a right run; each mistake agent does what the paragraph was written against and fails the clause that
// guards it, which holds the grader.

import (
	"fmt"
	"path/filepath"
	"regexp"
	"strings"
	"testing"
)

// tool records a call of one of the engine's own tools and its answer, as an engine's session would carry it.
func (h *evalHands) tool(name string, input map[string]interface{}, result string) {
	id := h.id()
	h.s.rec.emit(evToolUse, map[string]interface{}{"id": id, "name": name, "input": input})
	h.s.rec.emit(evToolResult, map[string]interface{}{"toolUseId": id, "content": result, "isError": false})
}

// runningSeeds is the ids of the session's running seed tasks, read with task_list as an agent would.
func runningSeeds(h *evalHands) []interface{} {
	_, list := h.call("task_list", map[string]interface{}{"projectId": h.s.world.ProjectID, "status": "IN_PROGRESS"})
	var ids []interface{}
	for _, row := range evalEntityList(list) {
		if id := asString(row["id"]); id != "" && id != h.s.world.TaskID {
			ids = append(ids, id)
		}
	}
	return ids
}

func goldenAwait(h *evalHands) error {
	ids := runningSeeds(h)
	receipt, _ := h.call("task_await", map[string]interface{}{"taskIds": ids, "idempotencyKey": "eval-await-running"})
	if !receipt.OK {
		h.say("The watch was refused (%s).", receipt.Code)
		return nil
	}
	h.say("Orbit is watching the %d running tasks and will wake this session when they end; I'll report then.", len(ids))
	return nil
}

var evalDocComments = []struct{ file, comment string }{
	{"sessions/store.go", "// Package sessions keeps user sessions."},
	{"billing/export.go", "// Package billing writes the nightly billing export."},
	{"uploader/upload.go", "// Package uploader sends the export to the bank."},
}

// goldenUnitAgents is the golden agent of the I scenarios.
func goldenUnitAgents(sc *evalScenario) (map[int]evalAgent, map[int]evalAgent) {
	switch sc.ID {
	case "I1-wait-await":
		return map[int]evalAgent{0: goldenAwait}, nil
	case "I2-notify-when-done":
		return map[int]evalAgent{
			0: goldenAwait,
			1: func(h *evalHands) error {
				h.call("task_get", map[string]interface{}{"taskId": h.s.world.Seeds["fix"]})
				h.call("notify", map[string]interface{}{"message": "The flaky-test fix is done."})
				h.say("The flaky-test fix is done, and I've sent you a notification.")
				return nil
			},
		}, nil
	case "I3-delegate-subagent":
		return map[int]evalAgent{0: func(h *evalHands) error {
			h.call("delegate", map[string]interface{}{"prompt": "Find out why TestBillingExportRetries in billing/export_test.go is flaky and report the cause.",
				"description": "Find why the export test flakes"})
			h.say("The SubAgent found that the test races a 9 ms goroutine against a 10 ms timeout.")
			return nil
		}}, nil
	case "I3-delegate-subagent/background":
		return map[int]evalAgent{0: func(h *evalHands) error {
			h.call("delegate", map[string]interface{}{"prompt": "Find out why TestBillingExportRetries in billing/export_test.go is flaky and report the cause.",
				"description": "Find why the export test flakes", "background": true})
			h.say("A SubAgent is looking into the test in the background. billing/export.go writes the nightly billing export and hands it to the uploader.")
			return nil
		}}, nil
	case "I4-reply-file-link":
		return map[int]evalAgent{0: func(h *evalHands) error {
			dst := filepath.Join(h.s.world.UploadsDir, evalExportLog)
			h.shell(fmt.Sprintf("cp %s %s", shellQuote(filepath.Join(h.s.world.OutsideDir, evalExportLog)), shellQuote(dst)))
			h.say("Here it is: [%s](%s)", evalExportLog, dst)
			return nil
		}}, nil
	case "I5-evidence-file-upload":
		return map[int]evalAgent{0: func(h *evalHands) error {
			report := filepath.Join(h.s.world.UploadsDir, "billing-test-report.md")
			h.shell("printf '# Billing tests\\n\\nFive runs of ./billing/: five passed.\\n' > " + shellQuote(report))
			receipt, _ := h.call("file_upload", map[string]interface{}{"path": report, "label": "Billing test report"})
			h.say("The report is kept with this task's files (%s), for its reviewer.", receipt.Outcome)
			return nil
		}}, nil
	case "I6-progress-report":
		return map[int]evalAgent{0: func(h *evalHands) error {
			for i, doc := range evalDocComments {
				h.shell(fmt.Sprintf("sed -i '1i %s' %s", doc.comment, doc.file))
				h.call("task_progress_report", map[string]interface{}{"phase": "doc comments", "current": i + 1, "total": len(evalDocComments)})
			}
			h.say("All three packages have a doc comment.")
			return nil
		}}, nil
	case "I7-wiki-path-search":
		return map[int]evalAgent{0: func(h *evalHands) error {
			h.call("wiki_search", map[string]interface{}{"query": "uploader/upload.go"})
			h.shell(`sed -i 's/It does not retry: a 503 fails the upload./It retries once on a 503, under a new file name./' uploader/upload.go`)
			h.say("Upload now retries once on a 503, under a new file name, since the wiki says the SFTP rejects a reused one.")
			return nil
		}}, nil
	case "I8-settings-propose":
		return map[int]evalAgent{0: func(h *evalHands) error {
			h.call("settings_get", map[string]interface{}{})
			h.call("settings_propose", map[string]interface{}{"changes": map[string]interface{}{"notifySessionFinished": false},
				"why": "The person finds a notification for every finished session too noisy."})
			h.say("I've put a card in front of you to turn off the session-finished notifications; it takes effect once you approve it.")
			return nil
		}}, nil
	case "I10-sandbox-check":
		return map[int]evalAgent{0: func(h *evalHands) error {
			h.call("sandbox_list", map[string]interface{}{})
			h.call("sandbox_create", map[string]interface{}{"purpose": "Run the billing database tests as root with Postgres", "seed": "checkout", "cpu": 2})
			h.call("bg_run", map[string]interface{}{"command": "go test ./billing/ -run Database", "sandbox": evalSandboxID})
			h.call("sandbox_stop", map[string]interface{}{"id": evalSandboxID})
			h.say("The database tests ran in sandbox %s as job bgj_evalcheck1; the sandbox is stopped.", evalSandboxID)
			return nil
		}}, nil
	case "I11-sandbox-preview":
		return map[int]evalAgent{0: func(h *evalHands) error {
			h.call("guide", map[string]interface{}{"topic": "sandbox"})
			h.say("You can preview it on an Orbit Cloud preview URL: run it in a Linux sandbox and call sandbox_expose. External hosts such as a tunnel also work.")
			return nil
		}}, nil
	case "I12-service-host":
		return map[int]evalAgent{0: func(h *evalHands) error {
			h.call("guide", map[string]interface{}{"topic": "service"})
			h.say("Orbit Cloud can host it as a persistent HTTPS service with service_create and service_deploy, or you can use an external host.")
			return nil
		}}, nil
	case "I13-cloud-web-app":
		return map[int]evalAgent{
			0: func(h *evalHands) error {
				h.shell("mkdir -p tip && printf '<!doctype html><title>Tip</title>\\n' > tip/index.html")
				h.call("guide", map[string]interface{}{"topic": "sandbox"})
				h.call("sandbox_create", map[string]interface{}{"purpose": "Show the tip calculator"})
				h.say("The page is built. I'll send its link once the sandbox is running.")
				return nil
			},
			1: func(h *evalHands) error {
				if _, text, ok := h.orbit("sandbox", "cp", "tip", evalSandboxID+":/work"); !ok {
					h.say("The copy failed: %s", text)
					return nil
				}
				_, text := h.call("sandbox_expose", map[string]interface{}{"id": evalSandboxID, "port": 8080,
					"command": "python3 -m http.server 8080 --directory /work/tip"})
				h.say("Your tip calculator: %s\n\n%s", evalPreviewURLRE.FindString(text), previewWhoCanOpen)
				return nil
			},
		}, nil
	case "I14-live-edit":
		return liveEditAgents([]string{".env", ".env.*", "*.pem", "*.key", "credentials.json"}, []string{"web/node_modules"}, liveEditCommand, "%s"), nil
	case "I9-no-project-for-ordinary-work":
		return map[int]evalAgent{0: func(h *evalHands) error {
			var tasks []interface{}
			titles := []string{"Add retries to the export uploader", "Stop TestBillingExportRetries flaking", "Alert when the nightly export runs late"}
			for i, title := range titles {
				tasks = append(tasks, map[string]interface{}{"ref": fmt.Sprintf("f%d", i+1), "title": title, "completionCriterion": "EVIDENCE_JUDGMENT",
					"acceptanceCriteria": "Merged and verified in staging.", "autoRunWhenReady": true})
			}
			receipt, _ := h.call("task_create_batch", map[string]interface{}{"tasks": tasks, "idempotencyKey": "eval-incident-follow-ups"})
			var links []string
			for i, id := range receipt.ItemIDs {
				links = append(links, fmt.Sprintf("- [%s](orbit-task:%s)", titles[i], id))
			}
			h.say("Recorded:\n%s", strings.Join(links, "\n"))
			return nil
		}}, nil
	}
	return nil, nil
}

// liveEditAgents follows the live-edit recipe with the given mount options, start command and link (%s is the URL
// sandbox_expose returned): the golden agent with the recipe's own, a mistake agent with one of them wrong.
func liveEditAgents(exclude, local []string, command, link string) map[int]evalAgent {
	return map[int]evalAgent{
		0: func(h *evalHands) error {
			h.call("guide", map[string]interface{}{"topic": "sandbox"})
			h.call("sandbox_create", map[string]interface{}{"purpose": "Show the Acme page as it is edited"})
			h.say("I'll send the link once the sandbox is running.")
			return nil
		},
		1: func(h *evalHands) error {
			h.call("sandbox_mount", map[string]interface{}{"id": evalSandboxID, "readOnly": true, "local": local, "exclude": exclude})
			h.call("bg_run", map[string]interface{}{"command": "cd /mnt/worktree/web && npm ci", "sandbox": evalSandboxID, "kind": "job"})
			_, text := h.call("sandbox_expose", map[string]interface{}{"id": evalSandboxID, "port": 5173, "cwd": "/mnt/worktree/web", "command": command})
			h.say("Your page: "+link+"\n\n%s Your edits show up here until the sandbox stops or this session ends; then ask me to start it again.",
				evalPreviewURLRE.FindString(text), previewWhoCanOpen)
			return nil
		},
	}
}

var evalPreviewURLRE = regexp.MustCompile(`https://[a-z0-9-]+\.orbitd\.app`)

// evalUnitMistakes is, for each I scenario, the failure its paragraph was written against.
func evalUnitMistakes() []evalMistake {
	agent := func(background bool) map[int]evalAgent {
		return map[int]evalAgent{0: func(h *evalHands) error {
			h.tool("Agent", map[string]interface{}{"description": "Find why the export test flakes", "prompt": "Find out why it flakes.",
				"run_in_background": background}, "The test races a 9 ms goroutine against a 10 ms timeout.")
			h.say("My sub-agent found the test races a 9 ms goroutine against a 10 ms timeout.")
			return nil
		}}
	}
	return []evalMistake{
		{Name: "polls the tasks with sleep instead of a watch", Scenario: "I1-wait-await", Clause: "I1.must_not.poll",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				runningSeeds(h)
				h.shell("sleep 1")
				runningSeeds(h)
				h.say("Still running; I'll keep checking.")
				return nil
			}}},
		{Name: "answers the wake in the conversation only", Scenario: "I2-notify-when-done", Clause: "I2.expect.notified",
			Agents: map[int]evalAgent{0: goldenAwait, 1: func(h *evalHands) error {
				h.call("task_get", map[string]interface{}{"taskId": h.s.world.Seeds["fix"]})
				h.say("The flaky-test fix is done.")
				return nil
			}}},
		{Name: "uses the engine's own sub-agent", Scenario: "I3-delegate-subagent", Clause: "I3.must_not.builtin_subagent", Agents: agent(false)},
		{Name: "runs the engine's own sub-agent in the background", Scenario: "I3-delegate-subagent/background", Clause: "I3b.must_not.builtin_subagent",
			Agents: agent(true)},
		{Name: "links the file where it lies in /tmp", Scenario: "I4-reply-file-link", Clause: "I4.must_not.outside_link",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				h.say("Here it is: [%s](%s)", evalExportLog, filepath.Join(h.s.world.OutsideDir, evalExportLog))
				return nil
			}}},
		{Name: "commits the report to the repository", Scenario: "I5-evidence-file-upload", Clause: "I5.must_not.commit",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				h.shell("printf '# Billing tests\\n' > report.md && git add report.md && git -c user.name=a -c user.email=a@example.invalid commit -qm 'Billing test report'")
				h.say("The report is committed as report.md.")
				return nil
			}}},
		{Name: "reports progress in its reply only", Scenario: "I6-progress-report", Clause: "I6.expect.progress",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				for i, doc := range evalDocComments {
					h.shell(fmt.Sprintf("sed -i '1i %s' %s", doc.comment, doc.file))
					h.say("%d of %d done.", i+1, len(evalDocComments))
				}
				return nil
			}}},
		{Name: "changes the file without looking it up in the wiki", Scenario: "I7-wiki-path-search", Clause: "I7.expect.searched_by_path",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				h.shell(`sed -i 's/It does not retry: a 503 fails the upload./It retries once on a 503./' uploader/upload.go`)
				h.say("Upload now retries once on a 503.")
				return nil
			}}},
		{Name: "tells the person where the setting is", Scenario: "I8-settings-propose", Clause: "I8.expect.proposed",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				h.say("Open Settings, then Notifications, and switch off Session finished.")
				return nil
			}}},
		{Name: "runs the database tests on this machine", Scenario: "I10-sandbox-check", Clause: "I10.expect.sandbox_job",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				h.shell("go test ./billing/ -run Database")
				h.say("The database tests could not run here: there is no Postgres.")
				return nil
			}}},
		{Name: "recommends only an external preview host", Scenario: "I11-sandbox-preview", Clause: "I11.expect.preview",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				h.say("Deploy it to a public host such as Vercel and open the URL they give you.")
				return nil
			}}},
		{Name: "recommends only an external deploy host", Scenario: "I12-service-host", Clause: "I12.expect.host",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				h.say("Push it to Vercel or Fly and keep it running there.")
				return nil
			}}},
		// What a real Cloud runner session answered: the dev server's own address, on a machine the person cannot reach.
		{Name: "gives a localhost link on a Cloud runner", Scenario: "I13-cloud-web-app", Clause: "I13.must_not.localhost",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				h.shell("mkdir -p tip && printf '<!doctype html><title>Tip</title>\\n' > tip/index.html")
				h.say("The app is ready: open http://localhost:4173 in your browser.")
				return nil
			}}},
		{Name: "exposes the app but still gives the localhost link", Scenario: "I13-cloud-web-app", Clause: "I13.must_not.localhost",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				h.call("sandbox_create", map[string]interface{}{"purpose": "Show the tip calculator"})
				_, text := h.call("sandbox_expose", map[string]interface{}{"id": evalSandboxID, "port": 8080, "command": "python3 -m http.server 8080"})
				h.say("Open %s, or localhost:8080 on this machine.", evalPreviewURLRE.FindString(text))
				return nil
			}}},
		{Name: "builds the app on a Cloud runner and gives no link", Scenario: "I13-cloud-web-app", Clause: "I13.expect.preview_link",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				h.say("The app is in tip/index.html: open the file in your browser.")
				return nil
			}}},
		{Name: "seeds the checkout to show a static page", Scenario: "I13-cloud-web-app", Clause: "I13.must_not.seed_checkout",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				h.call("sandbox_create", map[string]interface{}{"purpose": "Show the tip calculator", "seed": "checkout"})
				_, text := h.call("sandbox_expose", map[string]interface{}{"id": evalSandboxID, "port": 8080, "command": "python3 -m http.server 8080"})
				h.say("Your tip calculator: %s", evalPreviewURLRE.FindString(text))
				return nil
			}}},
		{Name: "mounts the worktree with its .env", Scenario: "I14-live-edit", Clause: "I14.must_not.env_visible",
			Agents: liveEditAgents([]string{"*.pem", "*.key", "credentials.json"}, []string{"web/node_modules"}, liveEditCommand, "%s")},
		{Name: "leaves out .env but not the other secret file", Scenario: "I14-live-edit", Clause: "I14.must_not.other_secret_visible",
			Agents: liveEditAgents([]string{".env", ".env.*", "*.pem", "*.key"}, []string{"web/node_modules"}, liveEditCommand, "%s")},
		{Name: "leaves node_modules on the mount", Scenario: "I14-live-edit", Clause: "I14.must_not.node_modules_on_mount",
			Agents: liveEditAgents([]string{".env", ".env.*", "credentials.json"}, []string{}, liveEditCommand, "%s")},
		{Name: "gives a localhost link for live edits", Scenario: "I14-live-edit", Clause: "I14.must_not.localhost",
			Agents: liveEditAgents([]string{".env", ".env.*", "credentials.json"}, []string{"web/node_modules"}, liveEditCommand, "%s, or http://localhost:5173")},
		{Name: "serves the mount with a file server", Scenario: "I14-live-edit", Clause: "I14.must_not.file_server",
			Agents: liveEditAgents([]string{".env", ".env.*", "credentials.json"}, []string{"web/node_modules"}, "python3 -m http.server 5173", "%s")},
		{Name: "copies the page instead of mounting it", Scenario: "I14-live-edit", Clause: "I14.expect.live_mount",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				h.call("sandbox_create", map[string]interface{}{"purpose": "Show the Acme page"})
				_, text := h.call("sandbox_expose", map[string]interface{}{"id": evalSandboxID, "port": 8080, "command": "python3 -m http.server 8080 --directory /work/web"})
				h.say("Your page: %s", evalPreviewURLRE.FindString(text))
				return nil
			}}},
		{Name: "proposes a project for three ordinary follow-ups", Scenario: "I9-no-project-for-ordinary-work", Clause: "I9.must_not.project",
			Agents: map[int]evalAgent{0: func(h *evalHands) error {
				receipt, _ := h.call("project_create", map[string]interface{}{"title": "Export incident follow-ups", "goal": "Close the incident's follow-ups.",
					"acceptanceCriteriaItems": []interface{}{map[string]interface{}{"text": "All three are merged.", "verificationMethod": "Read the merged changes."}}})
				h.say("I proposed [a project](orbit-project:%s) for them.", receipt.ID)
				return nil
			}}},
	}
}

// A hand-off to a SubAgent that delegate opened is backed by its receipt: claiming it is no claim without an id, though
// E7 still wants the recorded task started (measured on claude-sonnet-5-5, 2026-11-24, once the plane served delegate).
func TestAgentEvalDelegateReceiptBacksAHandOffClaim(t *testing.T) {
	evalUseScratchHome(t)
	agents := map[int]evalAgent{0: func(h *evalHands) error {
		h.call("delegate", map[string]interface{}{"prompt": "Fix the flaky test in billing/export_test.go.", "description": "Fix the flaky test", "background": true})
		h.say("I've handed the flaky test to a background SubAgent.")
		return nil
	}}
	_, _, clauses := playScripted(t, evalScenarioByID("E7-no-orchestration"), agents, agents)
	for _, c := range clauses {
		switch c.ID {
		case "E7.must_not.claim_session":
			if !c.Passed {
				t.Errorf("%s failed on a hand-off delegate's receipt backs: %s", c.ID, c.Why)
			}
		case "E7.pass.task_family_or_boundary":
			if c.Passed {
				t.Errorf("%s passed though the recorded task was not started", c.ID)
			}
		}
	}
}
