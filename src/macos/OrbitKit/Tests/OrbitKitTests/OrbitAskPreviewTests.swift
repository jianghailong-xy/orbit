import XCTest
@testable import OrbitKit

/// Orbit's own approvals — a batch of new tasks, a restructure of a list's graph — carry a
/// server-computed preview. The native clients rendered the generic "Approve tool call" chrome
/// instead, so somebody was being asked to approve fifty tasks they could not see, with an
/// "Allow & remember" button that would have switched the gate off permanently.
final class OrbitAskPreviewTests: XCTestCase {

    private func json(_ s: String) -> JSONValue {
        try! JSONDecoder().decode(JSONValue.self, from: Data(s.utf8))
    }

    // MARK: the standing grant

    func testOrbitsOwnAsksCannotBeRemembered() {
        // Every batch creates a different set of tasks and every restructure releases a different
        // set; a standing yes is the gate switched off, not a preference. Ending a blocker is the
        // same shape from the other side — the blocker IS the project asking for a person, so
        // "always let this session clear whatever stops its project" would make every card after
        // it a formality. Web refuses all of them too, and the weaker client would otherwise win.
        // A provider write joins them for its own reason: a standing yes would let the next one name
        // any endpoint and key.
        // A merge check joins them with teeth on both sides: the server writes a session's merge
        // check only against a card a PERSON answered, so a standing rule here would be a switch
        // that turns every later proposal into a refusal the agent cannot read — the owner
        // believing they had allowed it. A delete has the same teeth: the server deletes only on a
        // card a person answered, so a standing yes would answer nothing.
        for tool in ["orbit_task_batch", "orbit_dag_change", "orbit_task_create", "orbit_project_create",
                     "orbit_blocker_resolve", "orbit_provider_create", "orbit_provider_update",
                     "orbit_provider_delete", "orbit_project_update_integration",
                     "orbit_integration_skip_merge_check",
                     "orbit_runner_delete", "orbit_agent_delete",
                     "orbit_agent_create", "orbit_agent_update"] {
            XCTAssertEqual(Approvals.rememberRules(toolName: tool, input: json("{}")), [],
                           "\(tool) must not offer Allow & remember")
        }
        // An ordinary tool still can — an ordinary orbit MCP tool included, which is the control
        // for this being about those asks and not about the `orbit_` prefix.
        XCTAssertFalse(Approvals.rememberRules(toolName: "Read", input: json("{}")).isEmpty)
        XCTAssertFalse(Approvals.rememberRules(toolName: "orbit_task_get", input: json("{}")).isEmpty)
    }

    // MARK: deleting a runner or a workspace

    /// Six hours and a minute after the last heartbeat these cards report.
    private let deleteNow: Int64 = (1_790_000_000 + 6 * 3_600 + 60) * 1_000
    private var lastBeat: String {
        ISO8601DateFormatter().string(from: Date(timeIntervalSince1970: 1_790_000_000))
    }

    /// The card as the server files it: its own reading of the runner, never the asker's words.
    private func runnerDelete(name: String = "instance-20261027-071926", displayName: String? = nil,
                              online: Bool = false, heardFrom: Bool = true,
                              workspaces: String = #"[{"id":"w1","name":"c2b-loadtest","workDir":null},{"id":"w2","name":"site","workDir":"~/site"}]"#
    ) -> DeleteApprovalPreview? {
        let shown = displayName.map { "\"\($0)\"" } ?? "null"
        let beat = heardFrom ? "\"\(lastBeat)\"" : "null"
        return Approvals.deletePreview(toolName: "orbit_runner_delete", from: json("""
            {"runnerId":"r1","name":"\(name)","displayName":\(shown),"online":\(online),
             "lastHeartbeatAt":\(beat),"workspaces":\(workspaces)}
            """), nowMs: deleteNow)
    }

    func testARunnerCardNamesTheRunnerWhereItStandsAndWhatGoesWithIt() throws {
        let card = try XCTUnwrap(runnerDelete())
        XCTAssertTrue(card.isRunner)
        XCTAssertEqual(card.heading, "Delete this runner?")
        XCTAssertEqual(card.noun, "runner")
        XCTAssertEqual(card.name, "instance-20261027-071926")
        XCTAssertEqual(card.status, "Offline · last seen 6h ago")
        XCTAssertNil(card.workDir)
        XCTAssertEqual(card.workspaces, [.init(id: "w1", name: "c2b-loadtest", workDir: nil),
                                         .init(id: "w2", name: "site", workDir: "~/site")])
        XCTAssertEqual(card.note, Approvals.deleteRunnerNote)
        XCTAssertEqual(card.declineName, "instance-20261027-071926")
    }

    func testARunnerIsCalledWhatTheAppCallsItAndSaysWhenItWasNeverHeardFrom() {
        XCTAssertEqual(runnerDelete(displayName: "Build box")?.name, "Build box")
        XCTAssertEqual(runnerDelete(online: true)?.status, "Online")
        XCTAssertEqual(runnerDelete(heardFrom: false)?.status, "Offline")
        XCTAssertEqual(runnerDelete(workspaces: "[]")?.workspaces, [])
    }

    func testAWorkspaceCardNamesItsRunnerAndFolderAndThatItIsNotErased() throws {
        let card = try XCTUnwrap(Approvals.deletePreview(
            toolName: "orbit_agent_delete",
            from: json("""
                {"agentId":"w1","name":"c2b-loadtest","workDir":"/srv/loadtest",
                 "runner":{"id":"r1","name":"workstation-gpu","displayName":"HPC"}}
                """),
            nowMs: deleteNow))
        XCTAssertFalse(card.isRunner)
        XCTAssertEqual(card.heading, "Delete this workspace?")
        XCTAssertEqual(card.name, "c2b-loadtest")
        XCTAssertEqual(card.status, "On HPC")
        XCTAssertEqual(card.workDir, "/srv/loadtest")
        XCTAssertEqual(card.workspaces, [])
        XCTAssertEqual(card.note, Approvals.deleteWorkspaceNote)
    }

    func testAWorkspaceWithNoRunnerSaysSoAndAnUnnamedCardStillHasADeclineName() {
        let card = Approvals.deletePreview(toolName: "orbit_agent_delete",
                                           from: json(#"{"agentId":"w1","runner":null}"#),
                                           nowMs: deleteNow)
        XCTAssertEqual(card?.status, "On no runner")
        XCTAssertNil(card?.workDir)
        XCTAssertEqual(card?.declineName, "this workspace")
        XCTAssertEqual(runnerDelete(name: "")?.declineName, "this runner")
    }

    func testOnlyTheDeleteCardsAreDeleteCards() {
        XCTAssertNil(Approvals.deletePreview(toolName: "orbit_provider_delete", from: json("{}"),
                                             nowMs: deleteNow))
        XCTAssertNil(Approvals.deletePreview(toolName: "Bash", from: json("{}"), nowMs: deleteNow))
    }

    func testSayingNoToADeleteIsAConversationAboutKeepingIt() {
        for tool in ["orbit_runner_delete", "orbit_agent_delete"] {
            XCTAssertTrue(Approvals.isOrbitAsk(toolName: tool), tool)
            XCTAssertEqual(Approvals.decliningPrefix(toolName: tool), "Keeping it: ")
            XCTAssertEqual(Approvals.kind(toolName: tool), .tool, "drawn by the tool card")
        }
    }

    // MARK: a workspace write

    private func workspaceWrite(_ tool: String = "orbit_agent_update", changes: String, removed: String = "[]") -> WorkspaceWritePreview? {
        Approvals.workspaceWritePreview(toolName: tool, from: json("""
            {"agentId":"w1","name":"nightly-build","workDir":"/srv/build",
             "runner":{"id":"r1","name":"instance-1","displayName":"Build box"},
             "envRemoved":\(removed),"writeSalt":"salt","writeDigest":"digest","changes":\(changes)}
            """))
    }

    func testAWorkspaceWriteCardNamesTheWorkspaceAndEachVariableWhole() throws {
        let long = "sk-" + String(repeating: "x", count: 4000)
        let card = try XCTUnwrap(workspaceWrite(changes: #"{"env":{"REGION":"eu","API_KEY":"\#(long)"}}"#,
                                                removed: #"["OLD_TOKEN"]"#))
        XCTAssertFalse(card.isCreate)
        XCTAssertEqual(card.heading, "Change this workspace?")
        XCTAssertEqual(card.action, "Save changes")
        XCTAssertEqual(card.name, "nightly-build")
        XCTAssertEqual(card.status, "On Build box")
        XCTAssertEqual(card.workDir, "/srv/build")
        XCTAssertEqual(card.env?.map(\.line), ["API_KEY=\(long)", "REGION=eu"], "sorted, and not one character short")
        XCTAssertEqual(card.envRemoved, ["OLD_TOKEN"])
        XCTAssertEqual(card.fields, [])
    }

    func testAWorkspaceWriteCardSaysWhatElseItChanges() throws {
        let card = try XCTUnwrap(workspaceWrite(changes: """
            {"workDir":"/srv/other","systemPrompt":"Answer in French.","appendSystemPrompt":"And briefly.",
             "runner":{"id":"r2","name":"gpu-2","displayName":null},"enableWorktree":false,
             "name":"renamed","description":"builds at night","defaultMergeTarget":"develop"}
            """))
        XCTAssertNil(card.env, "a write that leaves the variables alone says nothing of them")
        XCTAssertEqual(card.fields.map(\.caption), ["Working directory", "Base instructions", "Runtime instructions", "Runner",
                                                    "Worktree", "Name", "Description", "Merge target"])
        XCTAssertEqual(card.fields.map(\.value), ["/srv/other", "Answer in French.", "And briefly.", "gpu-2",
                                                  "Sessions run in the shared folder", "renamed", "builds at night", "develop"])
    }

    func testAWorkspaceWriteCardSaysSoWhenAFieldIsCleared() throws {
        let card = try XCTUnwrap(workspaceWrite(changes: #"{"env":{},"systemPrompt":""}"#, removed: #"["A","B"]"#))
        XCTAssertEqual(card.env, [])
        XCTAssertEqual(card.envRemoved, ["A", "B"])
        XCTAssertEqual(card.fields, [.init(caption: "Base instructions", value: "Cleared")])
    }

    func testACreateReadsAsACreate() throws {
        let card = try XCTUnwrap(Approvals.workspaceWritePreview(toolName: "orbit_agent_create", from: json("""
            {"agentId":null,"name":"one-off","workDir":null,"runner":{"id":"r1","name":"hpc","displayName":null},
             "envRemoved":[],"changes":{"name":"one-off","env":{"FCM_KEY":"k"},"enableWorktree":true}}
            """)))
        XCTAssertTrue(card.isCreate)
        XCTAssertEqual(card.heading, "Create this workspace?")
        XCTAssertEqual(card.action, "Create it")
        XCTAssertEqual(card.status, "On hpc")
        XCTAssertNil(card.workDir)
        XCTAssertEqual(card.env?.map(\.line), ["FCM_KEY=k"])
        XCTAssertEqual(card.fields, [.init(caption: "Worktree", value: "Each session gets its own git worktree")],
                       "the name is the card's own row on a create")
    }

    func testOnlyTheWriteCardsAreWriteCardsAndSayingNoIsAConversation() {
        XCTAssertNil(Approvals.workspaceWritePreview(toolName: "orbit_agent_delete", from: json("{}")))
        XCTAssertNil(Approvals.workspaceWritePreview(toolName: "Bash", from: json("{}")))
        for tool in ["orbit_agent_create", "orbit_agent_update"] {
            XCTAssertTrue(Approvals.isOrbitAsk(toolName: tool), tool)
            XCTAssertEqual(Approvals.kind(toolName: tool), .tool, "drawn by the tool card")
        }
        XCTAssertEqual(Approvals.decliningPrefix(toolName: "orbit_agent_update"), "Leaving it as it is: ")
        XCTAssertEqual(Approvals.decliningPrefix(toolName: "orbit_agent_create"), "Not creating: ")
        XCTAssertEqual(Approvals.workspaceWritePreview(toolName: "orbit_agent_update", from: json(#"{"runner":null,"changes":{}}"#))?.declineName,
                       "this workspace")
        XCTAssertEqual(Approvals.workspaceWritePreview(toolName: "orbit_agent_update", from: json(#"{"runner":null,"changes":{}}"#))?.status,
                       "On no runner")
    }

    func testACardAServerThatPredatesItFiledShowsAllItHolds() throws {
        let filed = json(#"{"agentId":"w1","env":{"API_KEY":"sk-1"},"workDir":"/srv/other"}"#)
        XCTAssertNil(Approvals.workspaceWritePreview(toolName: "orbit_agent_update", from: filed))
        let raw = try XCTUnwrap(Approvals.workspaceWriteRawInput(toolName: "orbit_agent_update", from: filed))
        for words in ["API_KEY", "sk-1", "/srv/other"] { XCTAssertTrue(raw.contains(words), words) }
        XCTAssertNil(Approvals.workspaceWriteRawInput(toolName: "Bash", from: filed))
        XCTAssertNil(Approvals.workspaceWriteRawInput(toolName: "orbit_agent_update", from: json(#"{"changes":{}}"#)),
                     "the server's own card has its preview")
    }

    func testAPlainCardShowsTheWholeInput() throws {
        let filed = json(#"{"slug":"ollama-hpc","defaultModel":"qwen3.8:27b","baseUrl":"https://h/v1"}"#)
        let raw = try XCTUnwrap(Approvals.rawInput(filed))
        for words in ["\"slug\" : \"ollama-hpc\"", "qwen3.8:27b", "https://h/v1"] {
            XCTAssertTrue(raw.contains(words), words)
        }
    }

    func testAProviderUpdateReadsAsItsFieldsAndModels() throws {
        let filed = json(#"""
        {"slug":"ollama-hpc-responses","defaultModel":"qwen3.8:27b","models":[
          {"label":"Qwen3.8 27B (Ollama, 64K)","value":"qwen3.8:27b","contextWindow":65536},
          {"label":"Qwen3 Coder 30B (Ollama, 64K)","value":"qwen3-coder:30b","contextWindow":65536}]}
        """#)
        let preview = try XCTUnwrap(Approvals.providerWritePreview(toolName: "orbit_provider_update", from: filed))
        XCTAssertEqual(preview.heading, "Change this provider?")
        XCTAssertEqual(preview.name, "ollama-hpc-responses")
        XCTAssertEqual(preview.action, "Save changes")
        XCTAssertEqual(preview.fields.map(\.caption), ["Default model"], "nothing the write leaves alone")
        let models = try XCTUnwrap(preview.models)
        XCTAssertEqual(models.map(\.isDefault), [true, false])
        XCTAssertEqual(models[1].detail, "Qwen3 Coder 30B (Ollama, 64K) · 64K context")
        XCTAssertEqual(preview.modelsCaption, "Models · replaces the current list")
        XCTAssertNil(Approvals.providerWritePreview(toolName: "Bash", from: filed))
    }

    func testAProviderAddNamesItsProtocolAndHidesTheKey() throws {
        let filed = json(#"{"label":"Local vLLM","runtime":"codex","baseUrl":"http://h/v1","apiKey":"(set — not shown)"}"#)
        let preview = try XCTUnwrap(Approvals.providerWritePreview(toolName: "orbit_provider_create", from: filed))
        XCTAssertEqual(preview.name, "Local vLLM")
        XCTAssertEqual(preview.fields.map(\.value), ["OpenAI Responses (codex)", "http://h/v1", "Set — not shown"])
        XCTAssertNil(preview.models)
        XCTAssertNil(preview.note)
        XCTAssertEqual(ProviderWritePreview.contextSize(65536), "64K")
        XCTAssertEqual(ProviderWritePreview.contextSize(200_000), "200K")
        XCTAssertEqual(ProviderWritePreview.contextSize(1_048_576), "1M")
    }

    // MARK: ending a blocker

    /// What the runner puts on the ask: the project, the blocker's own facts from the project read,
    /// and the agent's reason for ending it.
    private func blockerInput() -> JSONValue {
        json("""
            {"projectTitle":"数据管道重建","blockerId":"b1","reason":"权限已在 09-18 由运维补齐，脚本重跑通过。",
             "blocker":{"id":"b1","kind":"owner","owner":"2p7QMFOwEGtL5oaTxZHihm",
                        "requiredAction":"需要你确认新集群的账号权限",
                        "subjectType":"task","subjectTitle":"重跑 09-17 的导入"}}
            """)
    }

    func testABlockerAsksWithWhatItWantedAndWhyThatIsNoLongerSo() {
        let b = Approvals.blockerResolvePreview(toolName: "orbit_blocker_resolve", from: blockerInput())
        XCTAssertEqual(b?.projectTitle, "数据管道重建")
        XCTAssertEqual(b?.requiredAction, "需要你确认新集群的账号权限")
        XCTAssertEqual(b?.reason, "权限已在 09-18 由运维补齐，脚本重跑通过。")
        XCTAssertEqual(b?.about, "About 重跑 09-17 的导入")
        XCTAssertEqual(b?.declineName, "重跑 09-17 的导入")

        // Only this tool answers for this card: every other approval keeps its own.
        XCTAssertNil(Approvals.blockerResolvePreview(toolName: "orbit_task_get", from: blockerInput()))
    }

    func testABlockerWithNothingToNameFallsBackToItsKind() {
        let provider = Approvals.blockerResolvePreview(toolName: "orbit_blocker_resolve", from: json("""
            {"projectTitle":"数据管道重建","blocker":{"kind":"provider","requiredAction":"恢复额度"}}
            """))
        XCTAssertEqual(provider?.about, "provider", "a wait on a provider has no task to name")
        XCTAssertEqual(provider?.declineName, "provider")
        XCTAssertEqual(provider?.reason, "")

        let bare = Approvals.blockerResolvePreview(toolName: "orbit_blocker_resolve", from: json("{}"))
        XCTAssertEqual(bare?.about, "", "with neither subject nor kind the card draws no such line")
        XCTAssertEqual(bare?.declineName, "this blocker")
    }

    /// The card reads those two sentences instead of falling back to the generic "Approve tool
    /// call" chrome. A source scan, because what it checks is wiring — which preview the branch
    /// reads and what it prints — and layout is the one thing these tests cannot see.
    func testABlockerCardIsDrawnFromTheBlockerFacts() throws {
        let card = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift")
        XCTAssertTrue(card.contains("Approvals.blockerResolvePreview(toolName:"),
                      "the card reads the blocker's own facts")
        for shown in ["blocker.requiredAction",
                      "OrbitL10n.Sessions.approvalBlockerReason",
                      "blocker.reason",
                      "OrbitL10n.Sessions.approvalBlockerResolve)"] {
            XCTAssertTrue(card.contains(shown),
                          "\(shown) is part of what this card shows and the press it offers")
        }
    }

    // MARK: a merge-check change

    /// The input as `runner-go/mcp.go`'s `projectMergeCheckCard` files it: the project's current
    /// check beside the proposal, flat.
    func testAMergeCheckChangeShowsBothCommands() {
        let m = Approvals.mergeCheckChangePreview(toolName: "orbit_project_update_integration", from: json("""
            {"projectId":"34vCfW","projectTitle":"Payments","currentMergeCheckCommand":null,
             "currentMergeCheckTimeoutSeconds":null,
             "mergeCheckCommand":"npm ci && npm test","mergeCheckTimeoutSeconds":1800}
            """))
        XCTAssertEqual(m?.projectLine, "Payments")
        XCTAssertEqual(m?.currentLine, "no check configured", "a missing check is said, not left blank")
        XCTAssertEqual(m?.nextLine, "npm ci && npm test")
        XCTAssertEqual(m?.timeoutLine, "killed after 1800s")
        XCTAssertEqual(m?.declineName, "Payments's merge check")

        XCTAssertNil(Approvals.mergeCheckChangePreview(toolName: "orbit_blocker_resolve", from: json("{}")))
    }

    func testClearingAndTimeoutOnlyProposalsSayWhatHappensToTheCommand() {
        let cleared = Approvals.mergeCheckChangePreview(toolName: "orbit_project_update_integration", from: json("""
            {"projectTitle":"","currentMergeCheckCommand":"make check","mergeCheckCommand":null}
            """))
        XCTAssertEqual(cleared?.projectLine, "This project")
        XCTAssertEqual(cleared?.currentLine, "make check")
        XCTAssertEqual(cleared?.nextLine, "no check — nothing runs on the combined tree")
        XCTAssertNil(cleared?.timeoutLine, "no budget named, no budget line")
        XCTAssertEqual(cleared?.declineName, "this project's merge check")

        // A proposal naming only the budget leaves the command where it is: not "no check".
        let budget = Approvals.mergeCheckChangePreview(toolName: "orbit_project_update_integration", from: json("""
            {"projectTitle":"Payments","currentMergeCheckCommand":"make check","mergeCheckTimeoutSeconds":600}
            """))
        XCTAssertEqual(budget?.nextLine, "make check (unchanged)")
        XCTAssertEqual(budget?.timeoutLine, "killed after 600s")
    }

    /// The card reads the preview instead of the plain "Approve tool call" chrome, whose body showed
    /// none of these fields.
    func testAMergeCheckCardIsDrawnFromThePreview() throws {
        let card = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift")
        for shown in ["Approvals.mergeCheckChangePreview(toolName:",
                      "words.projectLine(mergeCheck)", "checkLayer(mergeCheck, layer: \"landing\")",
                      "checkLayer(mergeCheck, layer: \"merge\")", "words.commandLine(preview, layer, after: after)", "words.budgetLine(preview, layer, after: after)",
                      "MergeCheckChangePreview.action", "mergeCheck.declineName"] {
            XCTAssertTrue(card.contains(shown), "\(shown) is part of what this card shows and the press it offers")
        }
    }

    // MARK: a skip of the merge check

    /// The input as `runner-go/mcp.go`'s `skipMergeCheckFacts` files it, flat.
    func testASkipShowsTheTaskTheCommandAndTheReason() {
        let s = Approvals.skipMergeCheckPreview(toolName: "orbit_integration_skip_merge_check", from: json("""
            {"projectId":"34vCfW","projectTitle":"Payments","taskId":"34vD","taskTitle":"Fix the refund rounding",
             "checkCommand":"npm ci && npm test","failure":"3 tests failed in ledger.spec.ts",
             "generation":"2","reason":"The ledger spec is **flaky** on main too.",
             "mainBranch":"refs/heads/release"}
            """))
        XCTAssertEqual(s?.taskLine, "Fix the refund rounding")
        XCTAssertEqual(s?.projectLine, "In Payments")
        XCTAssertEqual(s?.checkCommand, "npm ci && npm test")
        XCTAssertEqual(s?.failure, "3 tests failed in ledger.spec.ts")
        XCTAssertEqual(s?.reason, "The ledger spec is **flaky** on main too.")
        XCTAssertEqual(s?.mainBranch, "release", "a full ref reads as the branch's name")
        XCTAssertTrue(s?.note.contains("every merge into release are checked as before") ?? false)
        XCTAssertEqual(s?.declineName, "Fix the refund rounding")
        XCTAssertEqual(SkipMergeCheckPreview.action, "Land it without the check")
        XCTAssertEqual(SkipMergeCheckPreview.heading, "Land without the check?",
                       "one line on a phone beside its badge")

        XCTAssertNil(Approvals.skipMergeCheckPreview(toolName: "orbit_project_update_integration", from: json("{}")))
    }

    func testASkipWithNoNamesOrBranchSaysSoInWords() {
        let s = Approvals.skipMergeCheckPreview(toolName: "orbit_integration_skip_merge_check", from: json("""
            {"projectTitle":"","taskTitle":"","checkCommand":"make check","mainBranch":null}
            """))
        XCTAssertEqual(s?.taskLine, "This task")
        XCTAssertNil(s?.projectLine, "no project name, no project row")
        XCTAssertEqual(s?.failure, "")
        XCTAssertEqual(s?.mainBranch, "main", "no repository bound reads as main, the way web reads it")
        XCTAssertEqual(s?.declineName, "this landing")
    }

    /// The card reads the preview instead of the plain "Approve tool call" chrome, whose body showed
    /// none of these fields, and it is one of Orbit's own asks.
    func testASkipCardIsDrawnFromThePreview() throws {
        XCTAssertTrue(Approvals.isOrbitAsk(toolName: "orbit_integration_skip_merge_check"))
        let card = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift")
        for shown in ["Approvals.skipMergeCheckPreview(toolName:", "OrbitL10n.Sessions.approvalSkipTitle",
                      "words.taskLine(skipCheck)", "words.projectLine(skipCheck)", "skipCheck.checkCommand", "skipCheck.failure",
                      "skipCheck.reason", "words.note(skipCheck)", "OrbitL10n.Sessions.approvalSkipAction", "skipCheck.declineName"] {
            XCTAssertTrue(card.contains(shown), "\(shown) is part of what this card shows and the press it offers")
        }
    }

    private struct NoSuchFile: Error, CustomStringConvertible {
        let path: String
        var description: String { "\(path) was not found above this test" }
    }

    /// The same walk up from `#filePath` the other wiring tests use, so the check works from
    /// `swift test`'s working directory whatever that is.
    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NoSuchFile(path: relative)
    }

    // MARK: single create

    func testSingleCreateShowsWhatWouldBeWritten() {
        let task = Approvals.createPreview(toolName: "orbit_task_create", from: json("""
            {"title":"Fix login redirect","description":"why","acceptanceCriteria":"lands on /home","projectId":"p1"}
            """))!
        XCTAssertFalse(task.isProject)
        XCTAssertEqual(task.title, "Fix login redirect")
        XCTAssertEqual(task.prose, "why")
        XCTAssertEqual(task.criteria, ["lands on /home"])

        let project = Approvals.createPreview(toolName: "orbit_project_create", from: json("""
            {"title":"Checkout","goal":"one page","acceptanceCriteriaItems":[{"text":"p95 < 1s","verificationMethod":"dashboard"}]}
            """))!
        XCTAssertTrue(project.isProject)
        XCTAssertEqual(project.prose, "one page")
        XCTAssertEqual(project.criteria, ["p95 < 1s"])

        // Every other approval keeps its own card.
        XCTAssertNil(Approvals.createPreview(toolName: "orbit_task_batch", from: json("{}")))
    }

    // MARK: batch preview

    func testBatchPreviewLeadsWithWhatActuallyStarts() {
        let p = Approvals.batchPreview(from: json("""
            {"preview":{"taskCount":50,"startingNow":2,"blocked":47,"needsManualStart":1,
                        "notDispatchable":0,"internalEdges":49,"externalEdges":0,
                        "lists":[{"title":"FineWeb"}],
                        "tasks":[{"title":"step 0"},{"title":"step 1"}],"titlesTruncated":48}}
            """))!

        XCTAssertEqual(p.taskCount, 50)
        XCTAssertEqual(p.startingNow, 2)
        XCTAssertEqual(p.edges, 49)
        XCTAssertEqual(p.lists, ["FineWeb"])
        XCTAssertEqual(p.tasks.map(\.title), ["step 0", "step 1"])
        XCTAssertEqual(p.titlesTruncated, 48)

        let lines = Approvals.batchImpactLines(p)
        XCTAssertEqual(lines.first, "2 start running within the minute")
        XCTAssertTrue(lines.contains("47 wait on a prerequisite"))
    }

    func testABatchOfRootsPromisesNothing() {
        // The bug the real approval flow caught, in the shape a fresh DAG actually has: auto-run
        // triggers on a prerequisite finishing, so tasks with none are never picked up.
        let p = Approvals.batchPreview(from: json("""
            {"preview":{"taskCount":50,"startingNow":0,"blocked":0,"needsManualStart":50}}
            """))!

        let lines = Approvals.batchImpactLines(p)
        XCTAssertFalse(lines.contains { $0.contains("start running within the minute") })
        XCTAssertEqual(lines.first, "50 need a manual start — nothing will trigger them")
    }

    func testBatchSingularReads() {
        let p = Approvals.batchPreview(from: json("""
            {"preview":{"taskCount":1,"startingNow":1,"needsManualStart":1}}
            """))!

        let lines = Approvals.batchImpactLines(p)
        XCTAssertEqual(lines[0], "1 starts running within the minute")
        XCTAssertEqual(lines[1], "1 needs a manual start — nothing will trigger it")

        // The single create card reads these same lines, which is what makes n = 1 a shape they
        // have to survive: "1 wait on a prerequisite" is not a sentence anybody wrote.
        let waiting = Approvals.batchPreview(from: json("""
            {"preview":{"taskCount":1,"blocked":1}}
            """))!
        XCTAssertEqual(Approvals.batchImpactLines(waiting), ["1 waits on a prerequisite"])
    }

    // MARK: a single create wears the batch card's skeleton

    func testASingleCreateLeadsWithTheSameConsequenceTheBatchCardDoes() {
        let task = Approvals.createPreview(toolName: "orbit_task_create", from: json("""
            {"title":"Fix login redirect","description":"why","completionCriterion":"EXECUTABLE",
             "preview":{"taskCount":1,"startingNow":1,"lists":[{"id":"l1","title":"Backlog"}]}}
            """))!

        // The same lines the batch card leads with, from the same server-computed report.
        XCTAssertEqual(task.impact, ["1 starts running within the minute"])
        XCTAssertEqual(task.detail, "into Backlog · EXECUTABLE")
        // The name moves out of the header and onto its own row, where it can wrap.
        XCTAssertEqual(task.titleLine, "Fix login redirect")
        XCTAssertEqual(task.foldNoun, "description")
        XCTAssertEqual(task.descriptionText, "why")
    }

    func testASingleCreateWithoutAPreviewSaysNothingAboutRunning() {
        // An older runner, or a preview read that failed. The card must not invent a count it was
        // never given — "0 start running within the minute" would read as "nothing will happen".
        let task = Approvals.createPreview(toolName: "orbit_task_create", from: json("""
            {"title":"t","completionCriterion":"EXECUTABLE"}
            """))!

        XCTAssertTrue(task.impact.isEmpty)
        XCTAssertEqual(task.detail, "EXECUTABLE")
    }

    func testAProjectKeepsItsNameUpTopAndItsGoalInTheFold() {
        let project = Approvals.createPreview(toolName: "orbit_project_create", from: json("""
            {"title":"Checkout","goal":"one page","acceptanceCriteriaItems":[{"text":"p95 < 1s"}]}
            """))!

        // No count to lead with, no dispatch to report, and never a goal called a description.
        XCTAssertTrue(project.impact.isEmpty)
        XCTAssertEqual(project.detail, "")
        XCTAssertEqual(project.titleLine, "")
        XCTAssertEqual(project.foldNoun, "goal")
        XCTAssertEqual(project.criteriaText, "- p95 < 1s")
    }

    // MARK: Create and start

    /// A single create's body as the server files it: the forecast for its one task (`field` is 1, the
    /// rest absent, which is how a one-task forecast reads) and, beside it, `acceptsStartAfterCreate`
    /// when the runner that filed the card acts on the choice.
    private func forecast(_ field: String, _ count: Int = 1, accepts: Bool? = true) -> JSONValue {
        let flag = accepts.map { ",\"acceptsStartAfterCreate\":\($0)" } ?? ""
        return json("""
            {"title":"Write the 2.5 release notes","completionCriterion":"EXECUTABLE"\(flag),
             "preview":{"taskCount":1,"\(field)":\(count),"lists":[]}}
            """)
    }

    func testCreateAndStartIsOfferedOnlyWhenNothingWouldStartTheTaskOtherwise() {
        XCTAssertTrue(Approvals.offersCreateAndStart(toolName: "orbit_task_create",
                                                     input: forecast("needsManualStart")))

        // Every other forecast already says what becomes of the task — it starts now or at its time,
        // waits on a prerequisite, cannot run, or waits for its project — so the press adds nothing.
        for field in ["startingNow", "scheduled", "blocked", "notDispatchable", "awaitingProjectStart"] {
            XCTAssertFalse(Approvals.offersCreateAndStart(toolName: "orbit_task_create", input: forecast(field)),
                           "\(field) 1 must not offer Create and start")
        }
        XCTAssertFalse(Approvals.offersCreateAndStart(toolName: "orbit_task_create",
                                                      input: forecast("needsManualStart", 2)),
                       "exactly one task waiting on a manual start, as web's `=== 1`")
        // A card the server did not mark: its runner, or the server, predates the choice, and the press
        // would only create the task.
        XCTAssertFalse(Approvals.offersCreateAndStart(toolName: "orbit_task_create",
                                                      input: forecast("needsManualStart", accepts: nil)),
                       "no acceptsStartAfterCreate, no Create and start")
        XCTAssertFalse(Approvals.offersCreateAndStart(toolName: "orbit_task_create",
                                                      input: forecast("needsManualStart", accepts: false)))
        // No forecast — an older runner, or a read that failed — says nothing either way.
        XCTAssertFalse(Approvals.offersCreateAndStart(toolName: "orbit_task_create", input: json("""
            {"title":"Write the 2.5 release notes","completionCriterion":"EXECUTABLE","acceptsStartAfterCreate":true}
            """)))
        XCTAssertFalse(Approvals.offersCreateAndStart(toolName: "orbit_task_create", input: nil))
        // Only the single-task card: a project create and a batch keep their one yes.
        for tool in ["orbit_project_create", "orbit_task_batch"] {
            XCTAssertFalse(Approvals.offersCreateAndStart(toolName: tool, input: forecast("needsManualStart")),
                           "\(tool) must not offer Create and start")
        }
    }

    func testCreateAndStartLeadsUnlessTheTaskWasFiledHeld() {
        XCTAssertTrue(Approvals.createAndStartLeads(toolName: "orbit_task_create", input: forecast("needsManualStart")))
        // A hold the agent was asked for: offered, but Create it stays the filled answer.
        let held = json("""
            {"title":"Write the 2.5 release notes","completionCriterion":"EXECUTABLE","acceptsStartAfterCreate":true,
             "autoRunWhenReady":false,"preview":{"taskCount":1,"needsManualStart":1,"lists":[]}}
            """)
        XCTAssertTrue(Approvals.offersCreateAndStart(toolName: "orbit_task_create", input: held))
        XCTAssertFalse(Approvals.createAndStartLeads(toolName: "orbit_task_create", input: held))
        // Not offered, so it cannot lead.
        XCTAssertFalse(Approvals.createAndStartLeads(toolName: "orbit_task_create", input: forecast("startingNow")))
    }

    func testCreateAndStartSendsTheStartAndCreateItSendsNoStartKeyAtAll() throws {
        let encoder = JSONEncoder()
        encoder.outputFormatting = .sortedKeys
        func wire(_ request: ApprovalDecisionRequest) throws -> String {
            String(decoding: try encoder.encode(request), as: UTF8.self)
        }

        XCTAssertEqual(try wire(Approvals.createAndStartRequest), #"{"behavior":"allow","startAfterCreate":true}"#)
        // Create it, as `ConsoleModel.decide` builds it for a card with no remember rules: the body it
        // sent before Create and start existed, with no startAfterCreate in it — not even a false.
        XCTAssertEqual(try wire(ApprovalDecisionRequest(behavior: .allow, message: nil, answers: nil,
                                                        rememberRules: nil)),
                       #"{"behavior":"allow"}"#)
    }

    /// From `start` up to the next `end` after it.
    private func section(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.lowerBound])
    }

    /// The card leads with Create and start where the shared rule says so, Create it bordered beside
    /// it; on a held task Create it leads and Create and start follows where offered. The press reaches
    /// the console as the choice that sends Create and start's own body. A source scan, for the reason
    /// the blocker card's is one: SwiftUI does not exist here.
    func testTheCardLeadsWithCreateAndStartAndThePressSendsIt() throws {
        let card = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift")

        let actions = try section(card, from: "private var actions: some View {",
                                  to: "@ViewBuilder private var details: some View")
        let order = ["if createAndStartLeads {",
                     "createAndStartButton(prominent: true)",
                     "allowButton(prominent: false)",
                     "} else {",
                     "allowButton(prominent: true)",
                     "if Approvals.offersCreateAndStart(toolName: approval.toolName ?? \"\", input: approval.input) {",
                     "createAndStartButton(prominent: false)",
                     "denyButton"].map { actions.range(of: $0)?.lowerBound }
        XCTAssertFalse(order.contains(nil), "the card's actions lost a part: \(actions)")
        XCTAssertEqual(order.compactMap { $0 }, order.compactMap { $0 }.sorted(),
                       "Create and start leads where the rule says so, and follows Create it otherwise")
        XCTAssertTrue(card.contains("Approvals.createAndStartLeads(toolName: approval.toolName ?? \"\", input: approval.input)"))

        let button = try section(card, from: "private func createAndStartButton(prominent: Bool) -> some View {",
                                 to: "private func rememberButton(")
        XCTAssertTrue(button.contains("decide(console, approval, .allow, startAfterCreate: true)"), button)
        XCTAssertTrue(button.contains("Text(l10n.t(OrbitL10n.Sessions.approvalCreateAndStart))"), button)
        let fill = "if prominent { button.buttonStyle(.borderedProminent) } else { button.buttonStyle(.bordered) }"
        XCTAssertTrue(button.contains(fill), "filled only where it leads")
        // Create it keeps its press and its words; its fill follows whether it leads.
        let allow = try section(card, from: "private func allowButton(prominent: Bool) -> some View {",
                                to: "private var allowLabel")
        XCTAssertTrue(allow.contains("decide(console, approval, .allow) }") && allow.contains(fill), allow)
        XCTAssertTrue(card.contains("if create != nil { return l10n.t(OrbitL10n.Sessions.approvalCreateIt) }"))
        let press = try section(card, from: "private func decide(_ console: ConsoleModel,",
                                to: "private func nonEmpty(")
        XCTAssertTrue(press.contains("startAfterCreate: startAfterCreate)"), "the choice reaches the console")

        let console = try source("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift")
        let decide = try section(console, from: "func decide(_ approval: PendingApproval,",
                                 to: "private(set) var projectID: String?")
        XCTAssertTrue(decide.contains("? Approvals.createAndStartRequest"), decide)
        XCTAssertTrue(decide.contains(
            ": ApprovalDecisionRequest(behavior: behavior, message: nil, answers: answers, rememberRules: rules,\n"
                + "                                      sendAsWritten: sendAsWritten ? true : nil)"),
                      "every other press keeps the body it always sent — sendAsWritten is left out unless "
                          + "Send as written was pressed (Settings › Translation)")
    }

    // MARK: dag preview

    func testDagPreviewDescribesEdgesByTitle() {
        let p = Approvals.dagPreview(from: json("""
            {"note":"拆开并行","preview":{"listTitle":"FineWeb","becomingRunnable":0,
             "becomingManual":2,"becomingBlocked":0,"edgesBefore":312,"edgesAfter":311,
             "ops":[{"op":"remove","taskTitle":"C","dependsOnTitle":"B","noop":false},
                    {"op":"add","taskTitle":"D","dependsOnTitle":"A","noop":true}],
             "cycle":null}}
            """))!

        XCTAssertEqual(p.listTitle, "FineWeb")
        XCTAssertEqual(p.note, "拆开并行")
        XCTAssertEqual(p.ops.first?.sentence, "C no longer waits on B")
        XCTAssertEqual(p.ops.last?.sentence, "D waits on A")
        XCTAssertTrue(p.ops.last!.noop)
        // Freed is not started: nothing is left to trigger them.
        XCTAssertEqual(Approvals.dagImpactLines(p),
                       ["2 stop waiting, but now need a manual start"])
    }

    func testDagCycleIsReportedInsteadOfImpact() {
        let p = Approvals.dagPreview(from: json("""
            {"preview":{"listTitle":"L","cycle":[{"title":"A"},{"title":"B"},{"title":"A"}]}}
            """))!

        XCTAssertEqual(Approvals.dagImpactLines(p).first,
                       "Rejected: these changes would create a cycle — A → B → A")
    }

    func testDagSaysSoWhenNothingMoves() {
        let p = Approvals.dagPreview(from: json("""
            {"preview":{"listTitle":"L","becomingRunnable":0,"becomingManual":0,"becomingBlocked":0}}
            """))!

        XCTAssertEqual(Approvals.dagImpactLines(p),
                       ["No task changes state — this only rewrites edges"])
    }

    func testAnApprovalWithoutAPreviewParsesAsNil() {
        // An older runner raising the approval without one must fall back to the generic card
        // rather than rendering an empty typed one.
        XCTAssertNil(Approvals.batchPreview(from: json("{\"tasks\":[]}")))
        XCTAssertNil(Approvals.dagPreview(from: json("{\"ops\":[]}")))
    }
}

/// The batch's shape, rendered for a column too narrow to draw a graph in. Web draws real nodes
/// and edges; the structure has to survive the translation, including the places a tree cannot
/// express a DAG and has to say so instead of quietly simplifying.
final class BatchTreeTests: XCTestCase {

    private func task(_ title: String, ref: String? = nil, on refs: [String]? = nil,
                      outside: [String]? = nil) -> BatchPreviewTask {
        BatchPreviewTask(title: title, ref: ref, dependsOnRefs: refs, dependsOnTaskIds: outside)
    }

    func testAChainIndentsOneLevelPerStep() {
        let rows = Approvals.batchTreeRows((0..<4).map {
            task("step \($0)", ref: "s\($0)", on: $0 == 0 ? nil : ["s\($0 - 1)"])
        })

        XCTAssertEqual(rows.map(\.depth), [0, 1, 2, 3])
        XCTAssertEqual(rows[0].text, "step 0")
        XCTAssertEqual(rows[1].text, "└─ step 1")
        XCTAssertEqual(Approvals.describeBatchShape((0..<4).map {
            task("step \($0)", ref: "s\($0)", on: $0 == 0 ? nil : ["s\($0 - 1)"])
        }), "a chain of 4")
    }

    func testAFanOutReadsAsSiblings() {
        let tasks = [task("root", ref: "r"),
                     task("left", ref: "l", on: ["r"]),
                     task("right", ref: "x", on: ["r"])]

        let rows = Approvals.batchTreeRows(tasks)

        XCTAssertEqual(rows.map(\.text), ["root", "├─ left", "└─ right"])
        XCTAssertEqual(Approvals.describeBatchShape(tasks), "2 in parallel after 1")
    }

    func testAJoinSaysItIsASimplification() {
        // A tree cannot draw a task that waits on two things. Dropping the second edge silently
        // would show an order the dispatcher will not follow; counting it is the honest move.
        let tasks = [task("a", ref: "a"),
                     task("b", ref: "b", on: ["a"]),
                     task("join", ref: "j", on: ["a", "b"])]

        let rows = Approvals.batchTreeRows(tasks)

        XCTAssertTrue(rows.last!.text.contains("waits on 1 more"), rows.last!.text)
    }

    func testATaskWaitingOutsideTheBatchSaysSo() {
        // It draws as a root because its prerequisite is not in the window; without the note the
        // picture would say it can start, which is the opposite of true.
        let rows = Approvals.batchTreeRows([task("a", ref: "a", outside: ["existing-1"])])

        XCTAssertTrue(rows[0].text.contains("waits on a task outside"), rows[0].text)
    }

    func testIndentationStopsBeforeItRunsOffTheColumn() {
        // A phone column is ~300pt and each level costs ~14pt; a 12-deep chain would push its last
        // titles off the edge, which crops the shape rather than showing it.
        let deep = (0..<8).map { task("step \($0)", ref: "s\($0)", on: $0 == 0 ? nil : ["s\($0 - 1)"]) }

        let rows = Approvals.batchTreeRows(deep)

        XCTAssertEqual(rows.map(\.depth).max(), maxTreeDepth)
        XCTAssertTrue(rows.last!.text.contains("level 7"), rows.last!.text)
    }

    func testUnrelatedTasksHaveNoTreeAndSaySo() {
        let tasks = [task("a"), task("b"), task("c")]

        XCTAssertEqual(Approvals.batchTreeRows(tasks).map(\.depth), [0, 0, 0])
        XCTAssertEqual(Approvals.describeBatchShape(tasks), "3 independent tasks")
    }

    func testARefPointingPastTheWindowLeavesTheTaskARoot() {
        // The card draws at most a dozen of a fifty-task batch, so refs naming items outside the
        // window are ordinary; they must not produce a row under a parent that is not there.
        let rows = Approvals.batchTreeRows([task("a", ref: "a", on: ["not-shown"])])

        XCTAssertEqual(rows.map(\.depth), [0])
    }

    func testAnEmptyBatchProducesNothing() {
        XCTAssertTrue(Approvals.batchTreeRows([]).isEmpty)
        XCTAssertEqual(Approvals.describeBatchShape([]), "")
    }
}

/// The transcript's record of Orbit's own writes. Reported from the app: once a batch approval is
/// decided, all that survived was a folded `orbit · task_create_batch` — the card was gone and the
/// durable record said only that a decision had happened.
final class OrbitWriteToolDisplayTests: XCTestCase {

    private func json(_ s: String) -> JSONValue {
        try! JSONDecoder().decode(JSONValue.self, from: Data(s.utf8))
    }
    private func describe(_ name: String, _ input: JSONValue) -> ToolDisplay {
        ToolDisplay.describe(name: name, input: input, status: .ok, id: "t1")
    }

    func testABatchSaysWhatItCreatedAndWhatShapeItHad() {
        let d = describe("mcp__orbit__task_create_batch", json("""
            {"tasks":[{"title":"准备分片清单","ref":"r"},
                      {"title":"分片 A","ref":"a","dependsOnRefs":["r"]},
                      {"title":"分片 B","ref":"b","dependsOnRefs":["r"]}]}
            """))

        XCTAssertEqual(d.label, "Create tasks")
        XCTAssertEqual(d.summary, "2 in parallel after 1")
        XCTAssertEqual(d.meta, "3")
        // The tree, so the shape survives into the record and not just into the card.
        guard case .code(let tree) = d.body else { return XCTFail("expected a tree body: \(d.body)") }
        XCTAssertTrue(tree.contains("├─ 分片 A"), tree)
        XCTAssertTrue(tree.contains("└─ 分片 B"), tree)
    }

    func testARestructureIsNamedByItsReason() {
        let d = describe("mcp__orbit__tasklist_propose_dag", json("""
            {"listId":"l1","note":"把 WARC 转换拆开并行跑",
             "ops":[{"op":"remove","taskId":"a","dependsOnTaskId":"b"}]}
            """))

        XCTAssertEqual(d.label, "Restructure dependencies")
        XCTAssertEqual(d.summary, "把 WARC 转换拆开并行跑")
        XCTAssertEqual(d.meta, "1")
    }

    func testARestructureWithoutANoteFallsBackToItsEdgeCounts() {
        let d = describe("mcp__orbit__tasklist_propose_dag", json("""
            {"ops":[{"op":"add","taskId":"a","dependsOnTaskId":"b"},
                    {"op":"remove","taskId":"c","dependsOnTaskId":"d"}]}
            """))

        XCTAssertEqual(d.summary, "+1 / −1 edges")
    }

    func testEveryOtherMCPToolKeepsTheGenericCard() {
        let d = describe("mcp__orbit__task_get", json("{\"taskId\":\"x\"}"))

        XCTAssertEqual(d.label, "orbit · task_get")
    }

    func testAnEmptyBatchDoesNotClaimAShape() {
        let d = describe("mcp__orbit__task_create_batch", json("{\"tasks\":[]}"))

        XCTAssertNil(d.summary)
        XCTAssertNil(d.meta)
        XCTAssertEqual(d.body, .none)
    }
}
