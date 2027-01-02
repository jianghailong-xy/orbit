import Foundation

/// A task's engine and provider pins (docs/provider-engine-contract.md §1.2, board 6): what its runs use
/// instead of its assignee workspace's, read and written the web's way (TaskDetailPanel's Engine and
/// Provider fields). The engine is the CLI that runs it; the provider where its credential comes from —
/// one that engine runs. Unpinned, a task runs on what the server's `runsWith` says dispatch would use
/// (its project's coordinator session, else the workspace's newest person-opened session); an older
/// server sends none, and the assignee workspace's lastEngine/lastProvider stand in.
public struct TaskRunPin: Equatable, Sendable {
    /// The engine pinned on the task, nil when it inherits one.
    public let pinnedEngine: String?
    /// The credential pinned on the task, nil when it inherits one.
    public let pinnedProvider: String?
    /// What an unpinned task runs on, engine and provider both: the server's `runsWith`, else what the
    /// assignee's project last ran on.
    public let assigneeEngine: String
    public let assigneeProvider: String
    /// The key or pool, or Orbit's own models, an unpinned task runs on by the server's `runsWith` — what the Provider field says
    /// in place of "Engine default" while no engine is pinned. Nil on an engine's own sign-in, under a
    /// pin, and from an older server.
    public let runsWithKey: String?
    /// The model an unpinned task inherits from its project's coordinator (`runsWith.model`), nil when
    /// none is set, under an engine/provider pin, or from an older server.
    public let runsWithModel: String?
    /// The engine its runs use: its own pin, else — under a provider an older client pinned alone — that
    /// provider's default engine, else the assignee's.
    public let runEngine: String
    /// The engines the Engine field lists, in `ProviderEngines.all`'s order: every one these apps draw
    /// with the account's runners in view (`ProviderEngines.appleShowsEngine` — Cursor CLI once one of
    /// them knows it), and the task's own pin where it is one they don't, so the field still says what
    /// is pinned.
    public let engineChoices: [String]

    public init(task: TaskItem, assignee: Agent?, configured: [ConfiguredProvider], runners: [Runner]? = nil) {
        pinnedProvider = task.provider
        pinnedEngine = ProviderEngines.isEngine(task.engine) ? task.engine : nil
        // Under a pin it is the pin, which the fields already say.
        let unpinned = task.runsWith.flatMap { $0.source != nil && $0.source != "TASK_PIN" ? $0 : nil }
        if let unpinned {
            assigneeProvider = unpinned.provider ?? assignee?.defaultProvider ?? "claude"
            assigneeEngine = ProviderEngines.sessionEngine(unpinned.engine, provider: assigneeProvider,
                                                           configured: configured)
        } else {
            assigneeProvider = assignee?.defaultProvider ?? "claude"
            assigneeEngine = assignee?.defaultEngine(configured: configured) ?? "claude"
        }
        // The server calls Orbit's models built in, and they are no engine's own sign-in.
        let named = unpinned?.providerBuiltin == false || unpinned?.provider == OrbitModels.provider
        runsWithKey = pinnedEngine == nil && named ? unpinned?.provider : nil
        runsWithModel = pinnedEngine == nil && pinnedProvider == nil ? unpinned?.model : nil
        runEngine = pinnedEngine
            ?? pinnedProvider.flatMap { ProviderEngines.defaultEngine(ofProvider: $0, configured: configured) }
            ?? assigneeEngine
        let pinned = pinnedEngine
        engineChoices = ProviderEngines.all.filter { ProviderEngines.appleShowsEngine($0, runners: runners) || $0 == pinned }
    }

    /// What the Engine field says while no engine is pinned: the assignee's — or, under a provider an
    /// older client pinned alone, that provider's engine (web's placeholder).
    public var inheritedEngine: String { inheritedEngine(l10n: OrbitL10n(.en)) }

    /// `inheritedEngine` in the reader's language (`projects.taskAssigneeEngine`).
    public func inheritedEngine(l10n: OrbitL10n) -> String {
        pinnedProvider != nil
            ? ProviderEngines.cliName(runEngine)
            : l10n.t(OrbitL10n.Projects.taskAssigneeEngine, ["engine": .text(ProviderEngines.cliName(assigneeEngine))])
    }

    /// What "Engine default" runs a task on (only an engine named, contract §3.2): the runner's own
    /// sign-in, OpenCode's own configuration, the first DeepSeek key — by its name when there is one.
    public static func engineDefaultLabel(engine: String, firstDeepSeekKey: String?, runnerName: String?,
                                          l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch engine {
        case "dsh": return firstDeepSeekKey ?? l10n.t(OrbitL10n.Projects.taskFirstDeepSeekKey)
        case "opencode": return l10n.t(OrbitL10n.Projects.taskOpenCodeSignIn)
        case "pi": return l10n.t(OrbitL10n.Projects.taskPiConfig)
        default:
            return runnerName.map { l10n.t(OrbitL10n.Projects.taskSignInOn, ["runner": .text($0)]) }
                ?? l10n.t(OrbitL10n.Projects.taskRunnerSignIn)
        }
    }

    /// The credential whose model space the Model picker lists: the task's own pin, the engine's default
    /// credential under an engine pinned alone (DeepSeek Harness's first DeepSeek key), else the
    /// assignee's.
    public func runProvider(firstDeepSeekKey: String?) -> String {
        if let pinnedProvider { return pinnedProvider }
        guard let pinnedEngine else { return assigneeProvider }
        return pinnedEngine == "dsh" ? firstDeepSeekKey ?? "dsh" : pinnedEngine
    }

    /// The write the Engine field makes (board 6 ③), nil when nothing moves. A pinned credential the new
    /// engine does not run gives way to that engine's default, one it runs stays, and a model never
    /// survives the move. Back on the assignee's, nothing stays pinned.
    public func engineRequest(_ engine: String?, configured: [ConfiguredProvider]) -> UpdateTaskRequest? {
        guard engine != pinnedEngine else { return nil }
        guard let engine else { return UpdateTaskRequest(engine: .clear, provider: .clear, model: .clear) }
        let keep = pinnedProvider.map { ProviderEngines.engines(ofProvider: $0, configured: configured).contains(engine) }
        return UpdateTaskRequest(engine: .set(engine), provider: keep == false ? .clear : .keep, model: .clear)
    }

    /// The write the Provider field makes, nil when nothing moves: a credential is pinned with the
    /// engine it runs on — the shown one — so a task names the pair (contract §3.5); "Engine default"
    /// (nil) takes the credential pin back. The model goes with either.
    public func providerRequest(_ slug: String?) -> UpdateTaskRequest? {
        guard let slug else {
            return pinnedProvider == nil ? nil : UpdateTaskRequest(provider: .clear, model: .clear)
        }
        guard slug != pinnedProvider else { return nil }
        return UpdateTaskRequest(engine: .set(runEngine), provider: .set(slug), model: .clear)
    }
}
