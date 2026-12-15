import Foundation

/// Whether a runtime can put a human in the loop (`shared/src/dto.ts` `ApprovalSupport`).
public enum ApprovalSupport: String, Equatable, Sendable {
    case full
    case partial
    case none
}

/// What a session will actually do with an action nobody pre-approved (`shared/src/dto.ts`).
public enum UnapprovedAction: String, Equatable, Sendable {
    case allow
    case ask
    case deny
}

/// Derived permission semantics for an engine/mode pair (`shared/src/permissionSemantics.ts`).
public struct PermissionSemantics: Equatable, Sendable {
    public let mode: String
    public let unapproved: UnapprovedAction
    public let approvalSupport: ApprovalSupport
    public let honored: Bool
    public let note: String?
    public let shortNote: String?

    public init(mode: String, unapproved: UnapprovedAction, approvalSupport: ApprovalSupport,
                honored: Bool, note: String? = nil, shortNote: String? = nil) {
        self.mode = mode
        self.unapproved = unapproved
        self.approvalSupport = approvalSupport
        self.honored = honored
        self.note = note
        self.shortNote = shortNote
    }
}

/// Mirrors `shared/src/permissionSemantics.ts`.
public enum PermissionSemanticsTable {
    public static let piPermissionModes: [PermissionMode] = [
        .default, .acceptEdits, .plan, .auto, .dontAsk, .bypass,
    ]

    public static let grokPermissionModes: [PermissionMode] = [
        .default, .acceptEdits, .auto, .dontAsk, .bypass, .plan,
    ]

    private static let askModes: Set<String> = [
        PermissionMode.default.rawValue,
        PermissionMode.acceptEdits.rawValue,
        PermissionMode.plan.rawValue,
    ]

    private static let allowModes: Set<String> = [
        PermissionMode.auto.rawValue,
        PermissionMode.bypass.rawValue,
    ]

    public static func runtimeApprovalSupport(_ provider: String) -> ApprovalSupport {
        switch provider {
        case "claude", "antigravity", "pi":
            return .full
        case "kimi", "codex", "dsh", "grok", "cursor":
            return .partial
        default:
            return .none
        }
    }

    public static func autoAvailable(_ runtime: String, model: String, customProvider: Bool = false,
                                     modelCatalog: RunnerModelCatalog? = nil) -> Bool {
        if runtime != "claude" { return true }
        if customProvider { return true }
        if let reported = modelCatalog?.permissionModes(for: runtime, model: model) {
            return reported.contains(PermissionMode.auto.rawValue)
        }
        return AgentDefaults.autoCapableModels.contains(model)
    }

    public static func permissionModeAvailableOnRunner(_ mode: String, runsAsRoot: Bool? = nil) -> Bool {
        guard runsAsRoot == true else { return true }
        return !AgentDefaults.rootRefusedPermissionModes.contains { $0.rawValue == mode }
    }

    public static func derive(_ provider: String, permissionMode: String? = nil, model: String? = nil,
                              runsAsRoot: Bool? = nil,
                              modelCatalog: RunnerModelCatalog? = nil) -> PermissionSemantics {
        let mode = permissionMode ?? PermissionMode.dontAsk.rawValue
        let approvalSupport = runtimeApprovalSupport(provider)

        if provider == "grok" {
            guard grokPermissionModes.contains(where: { $0.rawValue == mode }) else {
                return PermissionSemantics(mode: mode, unapproved: .deny, approvalSupport: approvalSupport,
                                           honored: false, note: "Grok Build does not support this permission mode.")
            }
            let unapproved: UnapprovedAction = (mode == PermissionMode.bypass.rawValue || mode == PermissionMode.auto.rawValue)
                ? .allow
                : (mode == PermissionMode.dontAsk.rawValue || mode == PermissionMode.plan.rawValue) ? .deny : .ask
            return PermissionSemantics(mode: mode, unapproved: unapproved, approvalSupport: approvalSupport, honored: true)
        }

        // PI (`@earendil-works/pi-coding-agent`) over RPC with Orbit's fail-closed `orbit-gate.ts`.
        // Handled explicitly ahead of the Claude root check: PI runs as root without refusal.
        if provider == "pi" {
            let pi = ProviderEngines.cliName("pi")
            guard piPermissionModes.contains(where: { $0.rawValue == mode }) else {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .deny,
                    approvalSupport: approvalSupport,
                    honored: false,
                    note: "\(pi) does not support this permission mode. Session configuration is rejected; "
                        + "use Default, Accept Edits, Plan, Auto, Don’t Ask or Bypass.",
                    shortNote: "unsupported on \(pi); session configuration is rejected"
                )
            }
            if mode == PermissionMode.bypass.rawValue {
                return PermissionSemantics(mode: mode, unapproved: .allow, approvalSupport: approvalSupport, honored: true)
            }
            if mode == PermissionMode.auto.rawValue {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .allow,
                    approvalSupport: approvalSupport,
                    honored: true,
                    note: "Edits and commands inside the workspace run in Orbit’s sandbox without asking. "
                        + "Orbit’s routine classifier allows routine work itself and asks you via an approval card "
                        + "before boundary crossings, high-impact actions, or third-party MCP tools."
                )
            }
            if mode == PermissionMode.acceptEdits.rawValue {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .ask,
                    approvalSupport: approvalSupport,
                    honored: true,
                    note: "Edits inside the workspace run without asking. Commands, writes outside the workspace, "
                        + "and third-party MCP tools ask you first."
                )
            }
            if mode == PermissionMode.default.rawValue {
                return PermissionSemantics(mode: mode, unapproved: .ask, approvalSupport: approvalSupport, honored: true)
            }
            if mode == PermissionMode.plan.rawValue {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .deny,
                    approvalSupport: approvalSupport,
                    honored: true,
                    note: "\(pi) plans without modifying files: edits, shell commands, and mutating MCP tools "
                        + "are refused without asking."
                )
            }
            return PermissionSemantics(mode: mode, unapproved: .deny, approvalSupport: approvalSupport, honored: true)
        }

        if provider == "dsh" {
            guard DshRuntime.permissionModes.contains(where: { $0.rawValue == mode }) else {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .deny,
                    approvalSupport: approvalSupport,
                    honored: false,
                    note: "DeepSeek Harness does not support this permission mode. Session configuration is "
                        + "rejected; use Default, Auto or Don’t Ask.",
                    shortNote: "unsupported on DeepSeek Harness; session configuration is rejected"
                )
            }
            let beyondFiles: (String) -> String = { outcome in
                "Reading files, web tools and Orbit’s MCP tools run without asking, and so do commands that "
                    + "write no files, network ones included — except a push, a remote shell, an HTTP write, a "
                    + "GitHub, cluster, cloud or service change, a privilege change or a publish, which \(outcome); "
                    + "subagents are not available."
            }
            if mode == PermissionMode.auto.rawValue {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .allow,
                    approvalSupport: approvalSupport,
                    honored: true,
                    note: "Edits and commands inside the workspace and temporary directories run without asking. "
                        + "A command that must write elsewhere runs outside the file sandbox: Orbit allows a "
                        + "routine one itself (a commit in an isolated worktree, a build cache) and asks you "
                        + "about the rest, such as a push or an install. Third-party MCP tools ask you first. "
                        + beyondFiles("ask you first")
                )
            }
            if mode == PermissionMode.default.rawValue {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .ask,
                    approvalSupport: approvalSupport,
                    honored: true,
                    note: "Files are read-only: each write, by a tool or a command, asks you once before it runs. "
                        + beyondFiles("ask you first")
                )
            }
            return PermissionSemantics(
                mode: mode,
                unapproved: .deny,
                approvalSupport: approvalSupport,
                honored: true,
                note: "Files are read-only and every write is refused without asking. " + beyondFiles("are refused")
            )
        }

        if provider == CursorRuntime.engine {
            let cursor = ProviderEngines.cliName(CursorRuntime.engine)
            let supported = "use Accept Edits, Plan, Auto, Don’t Ask or Bypass."
            guard CursorRuntime.permissionModes.contains(where: { $0.rawValue == mode }) else {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .deny,
                    approvalSupport: approvalSupport,
                    honored: false,
                    note: mode == PermissionMode.default.rawValue
                        ? "\(cursor) cannot ask before it edits a file: it writes inside the workspace without "
                            + "asking in every mode. Session configuration is rejected; \(supported)"
                        : "\(cursor) does not support this permission mode. Session configuration is rejected; \(supported)",
                    shortNote: "unsupported on \(cursor); session configuration is rejected"
                )
            }
            if mode == PermissionMode.bypass.rawValue {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .allow,
                    approvalSupport: approvalSupport,
                    honored: true,
                    note: "Nothing asks. If your Cursor team turns off Run Everything, \(cursor) still sends requests, "
                        + "and Orbit asks you."
                )
            }
            if mode == PermissionMode.auto.rawValue {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .allow,
                    approvalSupport: approvalSupport,
                    honored: true,
                    note: "Edits inside the workspace and in temporary directories run without asking and are not reviewed. "
                        + "Orbit allows a routine command itself and asks you about the rest, such as a push or an install, "
                        + "and about other edits, MCP tools and web fetches."
                )
            }
            if mode == PermissionMode.acceptEdits.rawValue {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .ask,
                    approvalSupport: approvalSupport,
                    honored: true,
                    note: "Edits inside the workspace and in temporary directories run without asking. Other edits, "
                        + "commands, MCP tools and web fetches ask you first, except the few \(cursor) allows on its own, "
                        + "such as `ls`."
                )
            }
            if mode == PermissionMode.plan.rawValue {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .deny,
                    approvalSupport: approvalSupport,
                    honored: true,
                    note: "\(cursor) plans without writing files, and every command, edit, MCP tool and web fetch it asks "
                        + "to run is refused without asking. Orbit’s own tools run, except a write, which Plan refuses on "
                        + "every engine. If it switches itself out of Plan, Orbit stops the turn."
                )
            }
            return PermissionSemantics(
                mode: mode,
                unapproved: .deny,
                approvalSupport: approvalSupport,
                honored: false,
                note: "Commands, MCP tools, web fetches and other edits that would ask are refused without asking, but \(cursor) "
                    + "edits files inside the workspace and in temporary directories without asking in every mode, so those "
                    + "edits still run.",
                shortNote: "partly enforced, edits inside the workspace still run"
            )
        }

        if !permissionModeAvailableOnRunner(mode, runsAsRoot: runsAsRoot) {
            let refused = "This runner is deployed as root, and Claude Code refuses Bypass under root."
            if let model, !autoAvailable(provider, model: model, customProvider: false, modelCatalog: modelCatalog) {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .ask,
                    approvalSupport: approvalSupport,
                    honored: false,
                    note: "\(refused) This model has no Auto, so the session runs as Default instead: you are asked "
                        + "before an action nobody pre-approved.",
                    shortNote: "unavailable on a root runner"
                )
            }
            return PermissionSemantics(
                mode: mode,
                unapproved: .allow,
                approvalSupport: approvalSupport,
                honored: false,
                note: "\(refused) The session runs as Auto instead, which runs without stopping for a person.",
                shortNote: "unavailable on a root runner"
            )
        }

        if mode == PermissionMode.auto.rawValue, let model,
           !autoAvailable(provider, model: model, customProvider: false, modelCatalog: modelCatalog) {
            return PermissionSemantics(
                mode: mode,
                unapproved: .ask,
                approvalSupport: approvalSupport,
                honored: false,
                note: "Auto is not available on this model. The session runs as Default instead, so you are "
                    + "asked before an action nobody pre-approved.",
                shortNote: "not available on this model, runs as Default"
            )
        }

        if provider == "codex", !askModes.contains(mode), !allowModes.contains(mode) {
            return PermissionSemantics(
                mode: mode,
                unapproved: .allow,
                approvalSupport: approvalSupport,
                honored: false,
                note: "Don't Ask is not enforced on Codex: it takes no allowlist, so approvals stay off and "
                    + "actions you have not pre-approved still run.",
                shortNote: "not enforced here, everything is allowed"
            )
        }

        if allowModes.contains(mode) {
            return PermissionSemantics(mode: mode, unapproved: .allow, approvalSupport: approvalSupport, honored: true)
        }

        if askModes.contains(mode) {
            if approvalSupport == .none {
                return PermissionSemantics(
                    mode: mode,
                    unapproved: .deny,
                    approvalSupport: approvalSupport,
                    honored: false,
                    note: "This runtime cannot ask for approval, so actions you have not pre-approved are "
                        + "denied instead of prompting you.",
                    shortNote: "not enforced here, unapproved actions are denied"
                )
            }
            let note: String? = approvalSupport == .partial
                ? (provider == "codex"
                    ? "Codex asks before running commands and applying patches; commands it considers "
                        + "safe and read-only run without asking."
                    : "This runtime decides which tools warrant a prompt; the ones it considers safe "
                        + "run without asking.")
                : nil
            return PermissionSemantics(mode: mode, unapproved: .ask, approvalSupport: approvalSupport,
                                       honored: true, note: note)
        }

        let note: String? = approvalSupport == .partial
            ? "Tools this runtime considers safe still run without a prompt."
            : nil
        return PermissionSemantics(mode: mode, unapproved: .deny, approvalSupport: approvalSupport,
                                   honored: true, note: note)
    }
}
