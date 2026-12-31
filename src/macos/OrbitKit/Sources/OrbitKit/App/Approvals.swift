import Foundation

// Approval rendering + decision logic for the three card kinds:
//   • tool permission  → allow/deny (+ optional "remember same kind" rule)
//   • AskUserQuestion   → multiple-choice form; allow carries `answers`
//   • ExitPlanMode      → plan render; allow/deny
// Question/plan approvals are not repeatable, so they never get a remember rule. Ports the
// web's ApprovalPanel logic (bashCommandRules / rememberRulesFor) so behavior matches exactly;
// `src/shared/src/bash-rules.fixture.json` holds the cases both ends are proved against.

/// One AskUserQuestion question, parsed from the approval's `input.questions`.
public struct AskQuestion: Equatable, Sendable, Identifiable {
    public let header: String?
    public let question: String
    public let options: [AskOption]
    public let multiSelect: Bool
    public var id: String { question }
}

public struct AskOption: Equatable, Sendable, Identifiable {
    public let label: String
    public let description: String?
    public var id: String { label }
}

public enum Approvals {
    // MARK: AskUserQuestion

    public static func isQuestion(toolName: String) -> Bool { toolName == "AskUserQuestion" }
    public static func isPlan(toolName: String) -> Bool { toolName == "ExitPlanMode" }
    /// Orbit's own asks, raised by the runner's MCP tools rather than by the engine's permission
    /// prompt: a batch of new tasks, and a restructure of a list's dependency graph. Both carry a
    /// server-computed `preview` of what would happen, and both are rendered as their own card.
    public static func isTaskBatch(toolName: String) -> Bool { toolName == "orbit_task_batch" }
    public static func isDagChange(toolName: String) -> Bool { toolName == "orbit_dag_change" }
    /// The single creates, asked the same way: nothing is created on the owner's behalf without
    /// their yes. These carry the body about to be written rather than a preview.
    public static func isTaskCreate(toolName: String) -> Bool { toolName == "orbit_task_create" }
    public static func isProjectCreate(toolName: String) -> Bool { toolName == "orbit_project_create" }
    /// Whether what a create files goes into a project, which then says who sees it.
    public static func goesIntoProject(toolName: String?, input: JSONValue?) -> Bool {
        guard !isProjectCreate(toolName: toolName ?? ""), let input else { return false }
        let filed = { (value: JSONValue) in value["projectId"]?.stringValue?.isEmpty == false }
        if filed(input) { return true }
        guard case .array(let tasks)? = input["tasks"] else { return false }
        return tasks.contains(where: filed)
    }
    /// Ending one of a project's blockers: the one ask here that creates nothing. The blocker IS
    /// the project saying it needs a person, so the agent's part is to argue the condition is gone
    /// and the owner's is to agree or not. Web keys the same tool off `isBlockerResolve`.
    public static func isBlockerResolve(toolName: String) -> Bool { toolName == "orbit_blocker_resolve" }
    /// Changing a project's merge check — the check run on the combined tree before that project's
    /// work lands. The one integration setting an agent may propose: where the work LANDS is the
    /// owner's alone and the runner does not ask about it at all. Web keys it off
    /// `isMergeCheckChange`; both draw the two commands, here from `MergeCheckChangePreview`.
    public static func isMergeCheckChange(toolName: String) -> Bool {
        toolName == "orbit_project_update_integration"
    }
    /// Letting ONE landing go on without the merge check that stopped it. The other half of the
    /// merge-check subject and deliberately its own card: a skip is this landing unchecked, a change
    /// is every later one checked by something else. The server reads the card back by id, so a
    /// standing rule could answer nothing. Web keys it off `isSkipMergeCheck`; the card reads
    /// `SkipMergeCheckPreview`.
    public static func isSkipMergeCheck(toolName: String) -> Bool {
        toolName == "orbit_integration_skip_merge_check"
    }
    /// Deleting one of the account's runners, or one of its workspaces. The server deletes only on a
    /// card a person answered, so a standing rule could answer nothing. Web keys them off
    /// `isRunnerDelete` and `isWorkspaceDelete`; the card reads `DeleteApprovalPreview`.
    public static func isRunnerDelete(toolName: String) -> Bool { toolName == "orbit_runner_delete" }
    public static func isWorkspaceDelete(toolName: String) -> Bool { toolName == "orbit_agent_delete" }
    /// A session's write of what decides a workspace's next session: its variables, folder, system
    /// prompts, runner or worktree setting. The server writes only on a card a person answered, so a
    /// standing rule could answer nothing. Web keys them off `isWorkspaceCreate` and `isWorkspaceUpdate`;
    /// the card reads `WorkspaceWritePreview`.
    public static func isWorkspaceCreate(toolName: String) -> Bool { toolName == "orbit_agent_create" }
    public static func isWorkspaceUpdate(toolName: String) -> Bool { toolName == "orbit_agent_update" }
    /// Clearing the Orbit Cloud browser's saved logins (browser_clear_logins). The server clears only on a card a
    /// person answered, and files it with its own copy, which the plain card shows. Web keys it off its tool name.
    public static func isBrowserClearLogins(toolName: String) -> Bool { toolName == "orbit_browser_clear_logins" }
    /// Every ask Orbit raises for itself. What they share is how they are answered: a refusal is a
    /// conversation rather than a press (the composer is armed with the reason), and none of them
    /// can be waived with a standing rule — what is being asked for differs each time.
    public static func isOrbitAsk(toolName: String) -> Bool {
        isTaskBatch(toolName: toolName) || isDagChange(toolName: toolName)
            || isTaskCreate(toolName: toolName) || isProjectCreate(toolName: toolName)
            || isBlockerResolve(toolName: toolName) || isMergeCheckChange(toolName: toolName)
            || isSkipMergeCheck(toolName: toolName)
            || isRunnerDelete(toolName: toolName) || isWorkspaceDelete(toolName: toolName)
            || isWorkspaceCreate(toolName: toolName) || isWorkspaceUpdate(toolName: toolName)
            || isBrowserClearLogins(toolName: toolName)
    }
    /// A provider write — one of the owner's own providers created, changed or removed. Drawn and
    /// refused as a plain tool card (its input is the provider as it would be written, the key
    /// reduced to the fact that one is set), but never waived with a standing rule: that would be a
    /// yes to whatever endpoint and key the next one names. Web keys it off `isProviderWrite`.
    public static func isProviderWrite(toolName: String) -> Bool {
        toolName == "orbit_provider_create" || toolName == "orbit_provider_update"
            || toolName == "orbit_provider_delete"
    }
    /// Antigravity found `.agents/hooks.json` in this session's folder: the owner reviews and trusts
    /// this exact file (and the programs it runs) or switches the session to Bypass instead. Never
    /// waived with a standing rule and never answered through the composer-decline flow.
    public static func isAgyHooksTrust(toolName: String) -> Bool { toolName == "orbit_agy_hooks_trust" }

    /// Classify an approval into the card it renders as. Keyed on `toolName` — the reliable
    /// signal the control plane always sends — because the question/plan data is nested under
    /// `input` (`input.questions` / `input.plan`), not a top-level field. Mirrors the web's
    /// `toolName === 'AskUserQuestion'` / `=== 'ExitPlanMode'` checks.
    public static func kind(toolName: String?) -> PendingApproval.Kind {
        let name = toolName ?? ""
        if isQuestion(toolName: name) { return .question }
        if isPlan(toolName: name) { return .plan }
        return .tool
    }

    /// True when a transcript tool card merely duplicates a still-pending question/plan approval:
    /// the live interactive `ApprovalCard` renders the same question/plan just below, so also drawing
    /// the read-only tool card double-shows it. Suppress the card until it resolves (its `result`
    /// lands), after which it's the historical record (question + chosen answer, or the plan). Mirrors
    /// web Transcript.tsx (`(AskUserQuestion|ExitPlanMode) && live && !result → return null`). Matched
    /// by kind: an AskUserQuestion/ExitPlanMode blocks the turn, so at most one question/plan approval
    /// is ever pending at a time.
    public static func duplicatesPendingApproval(_ item: TranscriptItem,
                                                 pendingApprovals: [PendingApproval]) -> Bool {
        guard case .toolCall(let card) = item, card.result == nil else { return false }
        let k = kind(toolName: card.name)
        guard k == .question || k == .plan else { return false }
        return pendingApprovals.contains { $0.kind == k }
    }

    /// Parse `input.questions` → structured questions for the form. Empty when not an
    /// AskUserQuestion (or malformed).
    public static func parseQuestions(from input: JSONValue) -> [AskQuestion] {
        guard case .array(let arr)? = input["questions"] else { return [] }
        return arr.map { q in
            var options: [AskOption] = []
            if case .array(let raw)? = q["options"] {
                options = raw.map { AskOption(label: $0["label"]?.stringValue ?? "",
                                              description: $0["description"]?.stringValue) }
            }
            return AskQuestion(header: q["header"]?.stringValue,
                               question: q["question"]?.stringValue ?? "",
                               options: options,
                               multiSelect: q["multiSelect"]?.boolValue ?? false)
        }
    }

    // MARK: AskUserQuestion answers (picked options + free text)

    /// A question is answered once it has a picked option OR non-empty typed text — claude's
    /// AskUserQuestion always lets the user write their own answer instead of picking a listed one.
    public static func isAnswered(question: String,
                                  selections: [String: Set<String>],
                                  custom: [String: String]) -> Bool {
        if !(selections[question]?.isEmpty ?? true) { return true }
        return !trimmed(custom[question]).isEmpty
    }

    /// All questions answered (and there is at least one) — gates Submit. Mirrors the web's
    /// `complete = questions.length > 0 && questions.every(answered)`.
    public static func allAnswered(_ questions: [AskQuestion],
                                   selections: [String: Set<String>],
                                   custom: [String: String]) -> Bool {
        !questions.isEmpty && questions.allSatisfy {
            isAnswered(question: $0.question, selections: selections, custom: custom)
        }
    }

    /// Build the `answers` payload (question text → labels): the picked option labels plus any
    /// trimmed free text the user typed (appended). Skips questions with neither. Mirrors the
    /// web QuestionForm submit (single-select keeps option/text mutually exclusive in the UI).
    public static func buildAnswers(_ questions: [AskQuestion],
                                    selections: [String: Set<String>],
                                    custom: [String: String]) -> [String: [String]] {
        var answers: [String: [String]] = [:]
        for q in questions {
            var picks = Array(selections[q.question] ?? [])
            let typed = trimmed(custom[q.question])
            if !typed.isEmpty { picks.append(typed) }
            if !q.question.isEmpty, !picks.isEmpty { answers[q.question] = picks }
        }
        return answers
    }

    /// The reply-chip label for "Chat about this": the first question's header, else its text.
    public static func chatReplyLabel(_ questions: [AskQuestion]) -> String {
        let first = questions.first
        let header = trimmed(first?.header)
        return header.isEmpty ? (first?.question ?? "") : header
    }

    /// What a chat reply to a question card answers, for ✦ Optimize (`replyingTo`): each question as
    /// the card shows it, with its options (web `questionReplyContext`).
    public static func chatReplyContext(_ questions: [AskQuestion]) -> String {
        questions.map { q in
            let title = [trimmed(q.header), q.question].filter { !$0.isEmpty }.joined(separator: ": ")
                + (q.multiSelect ? " (pick any)" : "")
            let options = q.options.filter { !$0.label.isEmpty }.map { option in
                "- \(option.label)" + (option.description.map { $0.isEmpty ? "" : ": \($0)" } ?? "")
            }
            return ([title] + options).joined(separator: "\n")
        }.joined(separator: "\n\n")
    }

    // MARK: declining one of Orbit's own asks
    //
    // Saying no to a batch of tasks, a create or a restructure is a position, not a misfire: the
    // agent proposed something and the answer is "not this". So the decline hands the composer the
    // same reply the question card does — the refusal and what to do instead ride back together as
    // one deny+message, rather than the agent learning only that it was refused and guessing.
    // A plain tool-permission `Deny` keeps its old one-press meaning: refusing a shell command is
    // not a proposal being discussed, and asking for a sentence first would be a tax on saying no.

    /// What every card calls the control that hands its reply to the composer: a question's, one
    /// of Orbit's own asks, and the confirmation card's (`OwnerConfirmations.sendBackAction`). One
    /// word, because it is one thing — the alternative was three buttons doing the same thing under
    /// three names.
    public static let chatAction = OrbitL10n(.en).t(OrbitL10n.Sessions.ownerRequestChat)

    /// What the composer's bar says it is declining, ahead of the ask's own subject.
    public static func decliningPrefix(toolName: String) -> String {
        if isDagChange(toolName: toolName) { return "Leaving the graph alone: " }
        if isBlockerResolve(toolName: toolName) { return "Leaving this open: " }
        if isRunnerDelete(toolName: toolName) || isWorkspaceDelete(toolName: toolName) { return "Keeping it: " }
        if isWorkspaceUpdate(toolName: toolName) { return "Leaving it as it is: " }
        if isBrowserClearLogins(toolName: toolName) { return "Keeping the saved logins: " }
        return "Not creating: "
    }

    /// What the empty composer asks for while a decline is armed.
    public static let declinePlaceholder = OrbitL10n(.en).t(OrbitL10n.Sessions.approvalDeclinePlaceholder)

    private static func trimmed(_ s: String?) -> String {
        (s ?? "").trimmingCharacters(in: .whitespacesAndNewlines)
    }

    // MARK: remember-rule (allow + remember same kind)

    /// The rules for "allow + remember", or none when it doesn't apply: questions/plans aren't
    /// repeatable, and a Bash command with no clean prefix can't be generalized. A Bash line yields
    /// one rule per distinct sub-command (`bashCommandRules`); other tools get a tool-wide rule (no
    /// `ruleContent`). The running session stops asking, and the control plane keeps the rules on
    /// that session's workspace so its other sessions start with them too.
    /// Whether an approval card may offer "Allow & remember" on this runtime (web's
    /// `approvalRememberOffered`). Harness's approval bridge answers each ask once (allow-once /
    /// reject-once) and drops remember rules, so on `dsh` the next call would ask again.
    public static func rememberOffered(runtime: String) -> Bool { runtime != "dsh" }

    public static func rememberRules(toolName: String, input: JSONValue) -> [PermissionRule] {
        // Orbit's own asks have no repeatable form. Every batch creates a different set of tasks
        // and every restructure releases a different set, so "always allow" would be a standing
        // yes to whatever comes next — which is the gate switched off, not a preference. Web
        // refuses it for the same reason; without this the two clients disagree about whether the
        // approval can be waived, and the weaker one wins.
        // Orbit's own asks are all in that family, ending a blocker included: "always let this
        // session clear whatever stops its project" is the one rule that would make every card
        // after it a formality. (The blocker ask could not have worked with a rule anyway — it
        // comes from the runner's own gate, which asks every time whatever the engine holds.)
        if isQuestion(toolName: toolName) || isPlan(toolName: toolName)
            || isOrbitAsk(toolName: toolName) || isProviderWrite(toolName: toolName)
            || isAgyHooksTrust(toolName: toolName) { return [] }
        if toolName == "Bash" {
            guard let cmd = input["command"]?.stringValue else { return [] }
            if input["orbitScheduleCheckOnly"]?.boolValue == true {
                return cmd.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty ? [] : [PermissionRule(toolName: "Bash", ruleContent: cmd)]
            }
            return bashCommandRules(cmd)
        }
        return [PermissionRule(toolName: toolName)]
    }

    /// What each rule is called on the button: a Bash rule's command prefix ("git commit:*" →
    /// "git commit"), otherwise the tool's name. Web: `ruleNames`.
    public static func ruleNames(_ rules: [PermissionRule]) -> [String] {
        rules.map { rule in
            if rule.toolName == "Bash", let rc = rule.ruleContent, !rc.isEmpty {
                return rc.hasSuffix(":*") ? String(rc.dropLast(2)) : rc
            }
            return rule.toolName
        }
    }

    /// The scope shown on the "remember" button, capped at four names so a long compound line stays
    /// readable ("cd, git add, echo, grep +2"). Web: `rememberLabel`.
    public static func rememberLabel(_ rules: [PermissionRule]) -> String {
        let names = ruleNames(rules)
        return names.count <= 4
            ? names.joined(separator: ", ")
            : "\(names.prefix(4).joined(separator: ", ")) +\(names.count - 4)"
    }

    /// One rule per distinct sub-command of a Bash line, so `cd x && git add …` remembers both `cd`
    /// and `git add`, not just the leading `cd`. Empty when the line is blank, when no sub-command
    /// has a prefix worth remembering, or when any of them is a shell wrapper. A port of
    /// `bashCommandRules` in `@orbit/shared`.
    public static func bashCommandRules(_ command: String) -> [PermissionRule] {
        guard !command.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty else { return [] }
        let (segments, heads) = scanBashLine(command)
        // Codex sends commands as `/bin/bash -lc '…'`. Remembering the wrapper would be a standing
        // grant for arbitrary shell code, and a line with a wrapper anywhere in it is equally unsafe
        // to summarize by prefixes.
        if segments.contains(where: isBashShellWrapperCommand) { return [] }
        var seen = Set<String>()
        var rules: [PermissionRule] = []
        for head in heads {
            if let prefix = rememberedPrefix(head), !isBashCommandKeyword(prefix), seen.insert(prefix).inserted {
                rules.append(PermissionRule(toolName: "Bash", ruleContent: "\(prefix):*"))
            }
        }
        return rules
    }

    /// A heredoc whose operator has been read. Its delimiter is compared scalar by scalar, as a shell
    /// compares bytes: `String` equality would also take canonically equivalent text for the same.
    private struct Heredoc {
        let delimiter: [Unicode.Scalar]
        let stripTabs: Bool
        let quoted: Bool
    }

    /// The heredoc whose `<<` or `<<-` is at `start`, and the index just past its word, or nil when no
    /// word follows. The delimiter is the word with its quoting removed. A port of `readHeredoc` in
    /// `@orbit/shared`.
    private static func readHeredoc(_ chars: [Unicode.Scalar], at start: Int) -> (heredoc: Heredoc, end: Int)? {
        var i = start + 2
        let stripTabs = i < chars.count && chars[i] == "-"
        if stripTabs { i += 1 }
        while i < chars.count, chars[i] == " " || chars[i] == "\t" { i += 1 }
        let wordStart = i
        var delimiter: [Unicode.Scalar] = []
        var quoted = false
        while i < chars.count, !" \t\n;&|()<>".unicodeScalars.contains(chars[i]) {
            let c = chars[i]
            i += 1
            if c == "'" || c == "\"" {
                let end = chars[i...].firstIndex(of: c) ?? chars.count
                delimiter += chars[i..<end]
                i = end + 1
                quoted = true
            } else if c == "\\" {
                if i < chars.count { delimiter.append(chars[i]) }
                i += 1
                quoted = true
            } else {
                delimiter.append(c)
            }
        }
        return i == wordStart ? nil : (Heredoc(delimiter: delimiter, stripTabs: stripTabs, quoted: quoted), i)
    }

    /// Where the bodies of these heredocs end, reading from the line at `start`: just past the last
    /// one's terminator, or at the end of the command when a terminator never comes. Unless the
    /// delimiter is quoted, a backslash-newline joins two lines, and shells differ on whether what it
    /// joins can terminate, so nothing past such a line is read. A port of `endOfHeredocBodies` in
    /// `@orbit/shared`.
    private static func endOfHeredocBodies(_ chars: [Unicode.Scalar], from start: Int, _ heredocs: [Heredoc]) -> Int {
        var i = start
        for heredoc in heredocs {
            func terminates(_ text: ArraySlice<Unicode.Scalar>) -> Bool {
                (heredoc.stripTabs ? text.drop { $0 == "\t" } : text).elementsEqual(heredoc.delimiter)
            }
            while true {
                if i >= chars.count { return chars.count }
                let lineStart = i
                while i < chars.count, chars[i] != "\n" {
                    i += !heredoc.quoted && chars[i] == "\\" ? 2 : 1
                }
                let line = chars[lineStart..<min(i, chars.count)]
                i += 1
                if terminates(line) { break }
                var joined: [Unicode.Scalar] = []
                for c in line {
                    if c == "\n", joined.last == "\\" { joined.removeLast() } else { joined.append(c) }
                }
                if terminates(joined[...]) { return chars.count }
            }
        }
        return i
    }

    /// A shell line's top-level sub-commands, split at unquoted `;` `&&` `||` `|` and newlines.
    /// Quote- and backslash-aware, so an operator inside a quoted string stays literal (the `|` in
    /// `grep "a\|b"`): nothing escapes inside single quotes, a backslash escapes in double quotes and
    /// outside them, a `#` where a word could start runs to the end of the line and is dropped, and so
    /// is a heredoc's body, from the next newline to its terminator.
    /// Best-effort, not a full shell parser. A port of `bashSegments` in `@orbit/shared`, walked by
    /// scalar like the web walks by code unit — a `\r\n` is one `Character`, and the newline in it
    /// must still split.
    public static func bashSegments(_ command: String) -> [String] {
        scanBashLine(command).segments
    }

    /// Where the command substitution whose body starts at `start` ends: just past the `)` that closes
    /// a `$(`, or the backtick that closes one, or at the end of the command when nothing closes it.
    /// A port of `endOfSubstitution` in `@orbit/shared`.
    private static func endOfSubstitution(_ chars: [Unicode.Scalar], from start: Int, backtick: Bool) -> Int {
        var depth = 1
        var i = start
        while i < chars.count {
            let c = chars[i]
            if c == "\\" {
                i += 2
            } else if backtick {
                if c == "`" { return i + 1 }
                i += 1
            } else if c == "'" {
                i = (chars[(i + 1)...].firstIndex(of: "'") ?? chars.count - 1) + 1
            } else if c == "\"" {
                i += 1
                while i < chars.count, chars[i] != "\"" {
                    if chars[i] == "\\" {
                        i += 2
                    } else if let body = substitutionBody(chars, at: i) {
                        i = endOfSubstitution(chars, from: body, backtick: chars[i] == "`")
                    } else {
                        i += 1
                    }
                }
                i += 1
            } else if c == "`" {
                i = endOfSubstitution(chars, from: i + 1, backtick: true)
            } else if c == "(" {
                depth += 1
                i += 1
            } else if c == ")" {
                depth -= 1
                if depth == 0 { return i + 1 }
                i += 1
            } else {
                i += 1
            }
        }
        return chars.count
    }

    /// Where a command substitution opens at `i`, as the index its body starts at, or nil. `$((` is
    /// arithmetic. A port of `substitutionBodyAt` in `@orbit/shared`.
    private static func substitutionBody(_ chars: [Unicode.Scalar], at i: Int) -> Int? {
        if chars[i] == "`" { return i + 1 }
        guard chars[i] == "$", i + 1 < chars.count, chars[i + 1] == "(" else { return nil }
        return i + 2 < chars.count && chars[i + 2] == "(" ? nil : i + 2
    }

    /// The sub-commands of a line (`segments`), and each with its command substitutions replaced by
    /// `$_` (`heads`), which is what a rule is taken from. A port of `scanBashLine` in `@orbit/shared`.
    private static func scanBashLine(_ command: String) -> (segments: [String], heads: [String]) {
        let chars = Array(command.unicodeScalars)
        var out: [String] = []
        var heads: [String] = []
        var cur = String.UnicodeScalarView()
        var head = String.UnicodeScalarView()
        // The quote that is open: `'` and `"` as themselves, `$` for ANSI-C `$'…'`, which closes on `'`.
        var quote: Unicode.Scalar?
        var atWordStart = true
        var heredocs: [Heredoc] = []
        var inArithmetic = false
        var i = 0
        func add(_ c: Unicode.Scalar) {
            cur.append(c)
            head.append(c)
        }
        func add<S: Sequence>(_ cs: S) where S.Element == Unicode.Scalar {
            cur.append(contentsOf: cs)
            head.append(contentsOf: cs)
        }
        func endSegment() {
            out.append(String(cur))
            heads.append(String(head))
            cur = String.UnicodeScalarView()
            head = String.UnicodeScalarView()
            atWordStart = true
            inArithmetic = false
        }
        while i < chars.count {
            let c = chars[i]
            if quote == "'" {
                add(c)
                if c == "'" { quote = nil }
                i += 1
                continue
            }
            if quote != "$", let body = substitutionBody(chars, at: i) {
                // A command substitution runs a second command to build this one: one piece of this
                // sub-command, never split at what it holds, and no rule is taken from inside it.
                let end = endOfSubstitution(chars, from: body, backtick: c == "`")
                cur.append(contentsOf: chars[i..<end])
                head.append(contentsOf: "$_".unicodeScalars)
                atWordStart = false
                i = end
                continue
            }
            if let open = quote {
                if c == "\\", i + 1 < chars.count {
                    add(c)
                    add(chars[i + 1])
                    i += 2
                    continue
                }
                add(c)
                if c == (open == "$" ? "'" : open) { quote = nil }
                i += 1
                continue
            }
            if c == "\\", i + 1 < chars.count {
                add(c)
                add(chars[i + 1])
                // A line continuation is as if neither character were there, so the word state stays.
                if chars[i + 1] != "\n" { atWordStart = false }
                i += 2
                continue
            }
            if c == "\"" || c == "'" {
                quote = c
                add(c)
                atWordStart = false
                i += 1
                continue
            }
            if c == "$", i + 1 < chars.count, chars[i + 1] == "'" {
                quote = "$"
                add(c)
                add(chars[i + 1])
                atWordStart = false
                i += 2
                continue
            }
            if c == "#", atWordStart {
                while i < chars.count, chars[i] != "\n" { i += 1 }
                continue
            }
            if c == "<", i + 1 < chars.count, chars[i + 1] == "<", !inArithmetic {
                if i + 2 < chars.count, chars[i + 2] == "<" {
                    // A here-string: its text is the word after it, on this line.
                    add(chars[i...(i + 2)])
                    atWordStart = true
                    i += 3
                    continue
                }
                if let (heredoc, end) = readHeredoc(chars, at: i) {
                    heredocs.append(heredoc)
                    add(chars[i..<min(end, chars.count)])
                    i = end
                    continue
                }
            }
            if c == ";" || c == "\n" {
                endSegment()
                i += 1
                if c == "\n", !heredocs.isEmpty {
                    i = endOfHeredocBodies(chars, from: i, heredocs)
                    heredocs = []
                }
                continue
            }
            if c == "&" || c == "|", i + 1 < chars.count, chars[i + 1] == c {
                endSegment()
                i += 2
                continue
            }
            if c == "|" {
                endSegment()
                i += 1
                continue
            }
            // Between `$((` and `))` a `<<` is a shift. A bare `((` is arithmetic only in some shells,
            // and a plain `sh` takes the `<<` in it for a heredoc.
            if c == "(", i > 1, chars[i - 1] == "(", chars[i - 2] == "$" { inArithmetic = true }
            if c == ")", i > 0, chars[i - 1] == ")" { inArithmetic = false }
            add(c)
            atWordStart = c == " " || c == "\t" || c == "&" || c == "(" || c == ")" || c == "<" || c == ">"
            i += 1
        }
        endSegment()
        return (out, heads)
    }

    /// Leading command word(s) to auto-allow: skip `FOO=bar` assignments, take the program
    /// word, and add one following sub-command word when it looks like one — so
    /// `git commit -m x` → "git commit" and `ls -la` → "ls". nil when there's no clean program.
    public static func bashPrefix(_ command: String) -> String? {
        let cmd = command.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !cmd.isEmpty else { return nil }
        let toks = cmd.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).map(String.init)
        var i = 0
        while i < toks.count, isEnvAssignment(toks[i]) { i += 1 }
        guard i < toks.count, isCleanProgram(toks[i]) else { return nil }
        let prog = toks[i]
        if i + 1 < toks.count, isSubcommand(toks[i + 1]) { return "\(prog) \(toks[i + 1])" }
        return prog
    }

    /// A shell keyword that a command follows is no program, and a rule naming one would cover every
    /// command after it. A port of `isBashCommandKeyword` in `@orbit/shared`.
    public static func isBashCommandKeyword(_ prefix: String) -> Bool {
        ["if", "then", "elif", "else", "while", "until", "do", "time", "coproc"].contains(prefix)
    }

    /// Words that lead a command without being its program: what follows them is judged instead.
    private static let leadingKeywords: Set<String> = ["if", "then", "elif", "else", "while", "until", "do", "time",
        "coproc", "fi", "done", "esac", "!", "{", "}"]
    /// Words that open a construct whose next word is a name or a pattern, not a program to run.
    private static let constructHeaders: Set<String> = ["for", "select", "case", "function"]
    /// Programs whose second word picks what they do. A port of `SUBCOMMAND_PROGRAMS` in `@orbit/shared`.
    private static let subcommandPrograms: Set<String> = [
        "git", "gh", "npm", "pnpm", "yarn", "bun", "npx", "deno", "node-gyp",
        "docker", "podman", "kubectl", "helm", "terraform", "gcloud", "aws", "az",
        "go", "cargo", "rustup", "swift", "xcrun", "dotnet", "mvn", "gradle", "gradlew", "flutter", "adb",
        "pip", "pip3", "uv", "poetry", "conda", "brew", "apt", "apt-get",
        "systemctl", "launchctl", "defaults", "make", "orbit",
    ]
    /// Programs that change files or the environment, or run whatever they are given: allowed once,
    /// never remembered. A port of `NEVER_REMEMBERED` in `@orbit/shared`.
    private static let neverRemembered: Set<String> = [
        "cp", "mv", "rm", "rmdir", "ln", "chmod", "chown", "chgrp", "tee", "dd", "touch", "truncate",
        "mkdir", "install", "rsync", "unlink", "shred",
        "export", "env", "set", "unset", "declare", "typeset", "readonly", "local", "alias", "source", ".",
        "eval", "exec", "sudo", "doas", "xargs", "nohup", "timeout", "nice", "command", "builtin",
        // Shells and interpreters: a rule for one covers every script it is given.
        "sh", "bash", "zsh", "dash", "ksh", "fish", "node", "ruby", "perl", "php", "osascript", "awk", "gawk", "mawk",
        // `find -delete`/`-exec` and `sed -i` change files.
        "find", "sed",
        // Windows' shells, which run whatever they are given as well.
        "powershell", "pwsh", "cmd",
    ]
    /// The shells a Windows line can hand code to (`powershell -Command …`, `cmd /c …`), named as `programName`
    /// reads them. A port of `WINDOWS_SHELLS` in `@orbit/shared`.
    private static let windowsShells: Set<String> = ["powershell", "pwsh", "cmd"]

    /// The name a program word runs: its last path element, in lower case and without `.exe`, so that `Node.exe`
    /// and `C:\Windows\System32\cmd.exe` are `node` and `cmd`. A port of `programName` in `@orbit/shared`.
    static func programName(_ program: String) -> String {
        let name = (program.split(omittingEmptySubsequences: false, whereSeparator: { $0 == "/" || $0 == "\\" }).last
            .map(String.init) ?? program).lowercased()
        return name.hasSuffix(".exe") ? String(name.dropLast(4)) : name
    }
    /// Sub-commands that run any code or package they are given (`bun run x.ts`, `npm exec`), per
    /// program. A port of `RUNS_GIVEN_CODE` in `@orbit/shared`: `orbit sandbox`'s rule would cover
    /// `orbit sandbox exec`, which runs anything in a sandbox.
    private static let runsGivenCode: [String: Set<String>] = [
        "bun": ["run", "x", "exec", "repl"], "deno": ["run", "eval", "repl", "x"],
        "npm": ["exec"], "pnpm": ["exec", "dlx"], "yarn": ["exec", "dlx"],
        "orbit": ["sandbox"],
    ]

    /// `python`, `python3`, `python3.12`: interpreters too. A port of `PYTHON` in `@orbit/shared`.
    private static func isPython(_ name: String) -> Bool {
        name.hasPrefix("python") && name.dropFirst(6).allSatisfy { $0.isASCII && ($0.isNumber || $0 == ".") }
    }

    /// The prefix "always allow" remembers for one sub-command (its `head`), or nil for none: leading
    /// keywords skipped, nothing from inside a substitution, a second word only for a sub-command
    /// program (none that runs given code), and nothing for a program that changes files or the
    /// environment or interprets a script. A port of
    /// `rememberedPrefix` in `@orbit/shared`.
    static func rememberedPrefix(_ head: String) -> String? {
        let toks = head.split(whereSeparator: { $0 == " " || $0 == "\t" || $0 == "\n" }).map(String.init)
        var i = 0
        while i < toks.count, leadingKeywords.contains(toks[i]) || isEnvAssignment(toks[i]) { i += 1 }
        guard i < toks.count, !constructHeaders.contains(toks[i]), isCleanProgram(toks[i]) else { return nil }
        let prog = toks[i]
        let name = prog.split(separator: "/", omittingEmptySubsequences: false).last.map(String.init) ?? prog
        if neverRemembered.contains(programName(prog)) || isPython(programName(prog)) { return nil }
        guard subcommandPrograms.contains(name) else { return prog }
        guard i + 1 < toks.count, isSubcommand(toks[i + 1]), !(runsGivenCode[name]?.contains(toks[i + 1]) ?? false)
        else { return nil }
        return "\(prog) \(toks[i + 1])"
    }

    /// Whether one sub-command runs a shell with `-c`/`-lc`-style command execution. Codex wraps
    /// shell calls as `/bin/bash -lc '…'`, and a remember rule for that outer command would grant
    /// arbitrary shell code. A port of `isBashShellWrapperCommand` in `@orbit/shared`.
    public static func isBashShellWrapperCommand(_ segment: String) -> Bool {
        let toks = segment.split(whereSeparator: \.isWhitespace).map(String.init)
        var i = 0
        while i < toks.count, isEnvAssignment(toks[i]) { i += 1 }
        // A Windows shell given anything at all: its options are spelled many ways (-c, -Command, -enc, /c, /k).
        if i < toks.count, windowsShells.contains(programName(toks[i])) { return i + 1 < toks.count }
        guard i < toks.count,
              ["bash", "/bin/bash", "/usr/bin/bash", "sh", "/bin/sh", "/usr/bin/sh",
               "zsh", "/bin/zsh", "/usr/bin/zsh"].contains(toks[i]),
              i + 1 < toks.count else { return false }
        let option = toks[i + 1]
        if option == "--command" { return true }
        // `^-[A-Za-z]*c[A-Za-z]*$`
        guard option.first == "-" else { return false }
        let flags = option.dropFirst()
        return flags.contains("c") && flags.allSatisfy { $0.isASCII && $0.isLetter }
    }

    // Regex equivalents from the web (ASCII-only, like [A-Za-z…]):

    /// `^[A-Za-z_][A-Za-z0-9_]*=`
    static func isEnvAssignment(_ t: String) -> Bool {
        guard let eq = t.firstIndex(of: "="), eq != t.startIndex else { return false }
        let name = t[t.startIndex..<eq]
        guard let first = name.first, first == "_" || (first.isASCII && first.isLetter) else { return false }
        return name.allSatisfy { $0 == "_" || ($0.isASCII && ($0.isLetter || $0.isNumber)) }
    }

    /// `^[A-Za-z./_-][\w./-]*$`
    static func isCleanProgram(_ s: String) -> Bool {
        guard let f = s.first, isProgFirst(f) else { return false }
        return s.allSatisfy(isProgRest)
    }
    private static func isProgFirst(_ c: Character) -> Bool {
        (c.isASCII && c.isLetter) || c == "." || c == "/" || c == "_" || c == "-"
    }
    private static func isProgRest(_ c: Character) -> Bool {
        (c.isASCII && (c.isLetter || c.isNumber)) || c == "_" || c == "." || c == "/" || c == "-"
    }

    /// `^[A-Za-z][\w-]*$`
    static func isSubcommand(_ s: String) -> Bool {
        guard let f = s.first, f.isASCII, f.isLetter else { return false }
        return s.allSatisfy { ($0.isASCII && ($0.isLetter || $0.isNumber)) || $0 == "_" || $0 == "-" }
    }
}
