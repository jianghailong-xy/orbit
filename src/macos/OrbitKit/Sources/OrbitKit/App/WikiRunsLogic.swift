import Foundation

// The server's runs on Activity (design §2.2, mock 35 ④⑤; contract `jobs.read`, P9) — a port of the web's
// `src/web/src/lib/wikiRuns.ts`, word for word: the Runs band's rows — what kind of run, where it stands, how far it
// got and where it waits — and a run's call log, one model call a row. Both are held to
// `src/shared/src/wiki-server-execution.fixture.json` (`WikiServerExecutionCopyParityTests` here,
// `lib/wikiRuns.test.ts` there), and every constant below is looked up by its declaration in the web's file.
//
// Pure, with no SwiftUI, so it is tested on Linux like the rest of this directory.

/// Every word the Runs band, a run's page and the System model's state say. The web constant each mirrors is beside it.
public enum WikiRunsCopy {
    public static func runs(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runsTitle) }
    public static var runs: String { runs(OrbitL10n(.en)) }                                                // WIKI_RUNS
    public static func none(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runsNone) }
    public static var none: String { none(OrbitL10n(.en)) }                                                // WIKI_RUNS_NONE

    /// What a kind of run is called (`WIKI_RUN_KINDS`).
    public static func kind(_ kind: WikiJobKind, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch kind {
        case .verify:     return l10n.t(OrbitL10n.Wiki.runKindVerify)
        case .articles:   return l10n.t(OrbitL10n.Wiki.runKindArticles)
        case .import:     return l10n.t(OrbitL10n.Wiki.runKindImport)
        case .planDraft:  return l10n.t(OrbitL10n.Wiki.runKindPlanDraft)
        case .planRevise: return l10n.t(OrbitL10n.Wiki.runKindPlanRevise)
        case .docsBuild:  return l10n.t(OrbitL10n.Wiki.runKindDocsBuild)
        case .maintain:   return l10n.t(OrbitL10n.Wiki.runKindMaintain)
        case .smoke:      return l10n.t(OrbitL10n.Wiki.runKindSmoke)
        case .docsFollow: return l10n.t(OrbitL10n.Wiki.runKindDocsFollow)
        case .unknown:    return ""
        }
    }

    public static func queued(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runQueued) }
    public static var queued: String { queued(OrbitL10n(.en)) }                                            // WIKI_RUN_QUEUED
    public static func running(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runRunning) }
    public static var running: String { running(OrbitL10n(.en)) }                                          // WIKI_RUN_RUNNING
    public static func waitingRunner(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runWaitingRunner) }
    public static var waitingRunner: String { waitingRunner(OrbitL10n(.en)) }                              // WIKI_RUN_WAITING_RUNNER
    public static func waitingModel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runWaitingModel) }
    public static var waitingModel: String { waitingModel(OrbitL10n(.en)) }                                // WIKI_RUN_WAITING_MODEL
    public static func done(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runDone) }
    public static var done: String { done(OrbitL10n(.en)) }                                                // WIKI_RUN_DONE
    public static func failed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runFailed) }
    public static var failed: String { failed(OrbitL10n(.en)) }                                            // WIKI_RUN_FAILED
    public static func cancelled(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runCancelled) }
    public static var cancelled: String { cancelled(OrbitL10n(.en)) }                                      // WIKI_RUN_CANCELLED
    public static func nextInLine(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runNextInLine) }
    public static var nextInLine: String { nextInLine(OrbitL10n(.en)) }                                    // WIKI_RUN_NEXT_IN_LINE
    public static func starting(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runStarting) }
    public static var starting: String { starting(OrbitL10n(.en)) }                                        // WIKI_RUN_STARTING
    public static func noResult(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runNoResult) }
    public static var noResult: String { noResult(OrbitL10n(.en)) }                                        // WIKI_RUN_NO_RESULT
    public static func runsAhead(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.runsAhead, ["count": .number(count)])
    }
    public static func waited(_ duration: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.runWaited, ["duration": .text(duration)])
    }
    public static func retryingIn(_ duration: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.runRetryingIn, ["duration": .text(duration)])
    }
    public static func callsEnded(_ ended: Int, of total: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.runCallsEnded, ["ended": .number(ended), "total": .number(total)])
    }
    public static func nextCall(_ ahead: Int, waited duration: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        ahead == 0
            ? l10n.t(OrbitL10n.Wiki.runNextCallFirst, ["duration": .text(duration)])
            : l10n.t(OrbitL10n.Wiki.runNextCallAhead, ["ahead": .number(ahead), "duration": .text(duration)])
    }
    public static func calls(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.runCalls, ["count": .number(count), "formatted": .text(WikiArticleCopy.count(count, l10n: l10n))])
    }
    public static func tokens(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.runTokens, ["count": .text(WikiArticleCopy.count(count, l10n: l10n))])
    }
    public static func took(_ duration: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.runTook, ["duration": .text(duration)])
    }
    public static func started(_ ago: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.runStartedAgo, ["ago": .text(ago)])
    }

    /// What a maintenance run read of the repository, as its row's tag (`WIKI_RUN_TIER_WORDS`): a run that found
    /// another repository's folder read the sessions alone too.
    public static func tier(_ tier: WikiRepoTier, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch tier {
        case .git:                          return l10n.t(OrbitL10n.Wiki.runTierGit)
        case .folder:                       return l10n.t(OrbitL10n.Wiki.runTierFolder)
        case .sessions, .wrongRepository:   return l10n.t(OrbitL10n.Wiki.runTierSessions)
        case .unknown:                      return ""
        }
    }

    // MARK: the call log

    /// The log itself: the web table's name, and the section a run's page lists its calls under.
    public static func callsTitle(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.callsTitle) }
    public static var callsTitle: String { callsTitle(OrbitL10n(.en)) }                                    // WIKI_CALLS
    public static func call(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.callCol) }
    public static var call: String { call(OrbitL10n(.en)) }                                                // WIKI_CALL
    public static func callState(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.callStateCol) }
    public static var callState: String { callState(OrbitL10n(.en)) }                                      // WIKI_CALL_STATE
    public static func callWaited(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.callWaitedCol) }
    public static var callWaited: String { callWaited(OrbitL10n(.en)) }                                    // WIKI_CALL_WAITED
    public static func callRan(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.callRanCol) }
    public static var callRan: String { callRan(OrbitL10n(.en)) }                                          // WIKI_CALL_RAN
    public static func callTokens(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.callTokensCol) }
    public static var callTokens: String { callTokens(OrbitL10n(.en)) }                                    // WIKI_CALL_TOKENS
    public static func callQueued(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runQueued) }
    public static var callQueued: String { callQueued(OrbitL10n(.en)) }                                    // WIKI_CALL_QUEUED
    public static func callRunning(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runRunning) }
    public static var callRunning: String { callRunning(OrbitL10n(.en)) }                                  // WIKI_CALL_RUNNING
    public static func callDone(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runDone) }
    public static var callDone: String { callDone(OrbitL10n(.en)) }                                        // WIKI_CALL_DONE
    public static func callFailed(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runFailed) }
    public static var callFailed: String { callFailed(OrbitL10n(.en)) }                                    // WIKI_CALL_FAILED
    public static func callCancelled(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runCancelled) }
    public static var callCancelled: String { callCancelled(OrbitL10n(.en)) }                              // WIKI_CALL_CANCELLED
    public static let noValue = "—"                                                // WIKI_NO_VALUE
    public static func callAhead(_ ahead: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        ahead == 0 ? l10n.t(OrbitL10n.Wiki.callAheadNext) : l10n.t(OrbitL10n.Wiki.callAheadCount, ["ahead": .number(ahead)])
    }
    public static func retries(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.callRetries, ["count": .number(count)])
    }
    public static func callTokens(_ input: Int, _ output: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        "\(WikiArticleCopy.count(input, l10n: l10n)) → \(WikiArticleCopy.count(output, l10n: l10n))"
    }
    public static func ran(_ duration: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.callRan, ["duration": .text(duration)])
    }
    public static func foot(_ calls: Int, input: Int, output: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.runFoot, [
            "calls": .text(WikiRunsCopy.calls(calls, l10n: l10n)),
            "input": .text(WikiArticleCopy.count(input, l10n: l10n)),
            "output": .text(WikiArticleCopy.count(output, l10n: l10n)),
        ])
    }
    public static func soFar(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.runSoFar) }
    public static var soFar: String { soFar(OrbitL10n(.en)) }                                              // WIKI_RUN_SO_FAR
    public static func showingLast(_ shown: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Wiki.runShowingLast, ["shown": .number(shown)])
    }

    // MARK: the System model's state (mock 35 ③)

    /// A state as the settings page, Set up and the Runs band say it (`WIKI_MODEL_STATE_WORDS`).
    public static func modelState(_ state: WikiSystemModelState, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch state {
        case .up:               return l10n.t(OrbitL10n.Wiki.modelStateUp)
        case .down:             return l10n.t(OrbitL10n.Wiki.modelStateDown)
        case .authFailed:       return l10n.t(OrbitL10n.Wiki.modelStateAuthFailed)
        case .unconfigured:     return l10n.t(OrbitL10n.Wiki.modelStateUnconfigured)
        case .workerNotRunning: return l10n.t(OrbitL10n.Wiki.modelStateWorkerNotRunning)
        case .unknown:          return ""
        }
    }

    public static func systemModel(_ l10n: OrbitL10n) -> String { l10n.t(OrbitL10n.Wiki.systemModel) }
    public static var systemModel: String { systemModel(OrbitL10n(.en)) }                                  // WIKI_SYSTEM_MODEL
    /// `System model · qwen3.8-27b-fp8`, or the bare words while no model is named (`wikiSystemModelLabel`).
    public static func systemModelLabel(_ model: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let model, !model.isEmpty else { return systemModel(l10n) }
        return "\(systemModel(l10n)) · \(model)"
    }
}

/// One run's row on the Runs band (the web's `WikiRunRow`).
public struct WikiRunRow: Equatable, Sendable {
    /// ok: a green dot; warn: amber, it waits; error: red, it broke; spin: it runs; none: grey.
    public enum Mark: String, Sendable { case ok, warn, error, spin, none }
    /// plain: the state in the label colour; warn: amber; error: red; muted: grey.
    public enum Tone: String, Sendable { case plain, warn, error, muted }

    public let kind: String
    public let mark: Mark
    public let tone: Tone
    public let state: String
    /// What follows the state, ` · ` between its parts; empty when there is nothing to add.
    public let text: String
    public let when: String

    public init(kind: String, mark: Mark, tone: Tone, state: String, text: String, when: String) {
        self.kind = kind
        self.mark = mark
        self.tone = tone
        self.state = state
        self.text = text
        self.when = when
    }
}

/// What a maintenance run read of the repository, as a tag on its row (the web's `WikiRunTier`, design §7.4).
public struct WikiRunTier: Equatable, Sendable {
    /// plain: git; muted: the folder; warn: amber, the code checks wait; error: red, somebody has to set the folder right.
    public enum Tone: String, Sendable { case plain, muted, warn, error }

    public let tier: String
    public let tone: Tone
    /// Why it read the sessions alone; nil on git and the folder.
    public let reason: String?

    public init(tier: String, tone: Tone, reason: String?) {
        self.tier = tier
        self.tone = tone
        self.reason = reason
    }
}

/// One row of a run's call log (the web's `WikiCallRow`).
public struct WikiCallRow: Equatable, Sendable {
    /// ok: green; warn: amber; error: red; run: blue; muted: grey.
    public enum Tone: String, Sendable { case ok, warn, error, run, muted }

    public let call: String
    public let state: String
    public let retries: String?
    public let tone: Tone
    public let waited: String
    public let ran: String
    public let tokens: String
    /// The phone's second line: `waited 1s · ran 14s · 1,204 → 296 tokens`.
    public let line: String
    public let error: String?

    public init(call: String, state: String, retries: String?, tone: Tone, waited: String, ran: String, tokens: String,
                line: String, error: String?) {
        self.call = call
        self.state = state
        self.retries = retries
        self.tone = tone
        self.waited = waited
        self.ran = ran
        self.tokens = tokens
        self.line = line
        self.error = error
    }
}

public enum WikiRunsLogic {
    /// How a model's state is coloured: up green; down amber — it comes back by itself; the rest red (`wikiModelTone`).
    public enum ModelTone: String, Sendable { case up, warn, error }

    public static func modelTone(_ state: WikiSystemModelState) -> ModelTone {
        switch state {
        case .up:   return .up
        case .down: return .warn
        default:    return .error
        }
    }

    /// `41s`, `1m 12s`, `6m`, `1h 3m`, `2d 4h` — the web's `wikiDuration`.
    public static func duration(_ seconds: Double, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let s = max(0, Int(seconds.isFinite ? seconds.rounded(.down) : 0))
        if s < 60 { return l10n.t(OrbitL10n.Wiki.durSeconds, ["s": .number(s)]) }
        if s < 3600 {
            return s % 60 == 0
                ? l10n.t(OrbitL10n.Wiki.durMinutes, ["m": .number(s / 60)])
                : l10n.t(OrbitL10n.Wiki.durMinutesSeconds, ["m": .number(s / 60), "s": .number(s % 60)])
        }
        if s < 86_400 {
            let minutes = (s % 3600) / 60
            return minutes == 0
                ? l10n.t(OrbitL10n.Wiki.durHours, ["h": .number(s / 3600)])
                : l10n.t(OrbitL10n.Wiki.durHoursMinutes, ["h": .number(s / 3600), "m": .number(minutes)])
        }
        let hours = (s % 86_400) / 3600
        return hours == 0
            ? l10n.t(OrbitL10n.Wiki.durDays, ["d": .number(s / 86_400)])
            : l10n.t(OrbitL10n.Wiki.durDaysHours, ["d": .number(s / 86_400), "h": .number(hours)])
    }

    /// Seconds from `from` to `to` (an ISO time), or nil when either is not one.
    private static func between(_ from: String?, _ to: String?) -> Double? {
        guard let from, let to, let start = RelativeTime.parse(from), let end = RelativeTime.parse(to) else { return nil }
        return max(0, end.timeIntervalSince(start))
    }

    private static func between(_ from: String?, _ now: Date) -> Double? {
        guard let from, let start = RelativeTime.parse(from) else { return nil }
        return max(0, now.timeIntervalSince(start))
    }

    private static func join(_ parts: [String?]) -> String {
        parts.compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: " · ")
    }

    /// A failure's first line: what a row has room for.
    private static func firstLine(_ text: String?) -> String? {
        let line = (text ?? "").split(separator: "\n", omittingEmptySubsequences: false).first.map(String.init)?
            .trimmingCharacters(in: .whitespaces) ?? ""
        return line.isEmpty ? nil : line
    }

    /// The run's row (mock 35 ④) — the web's `wikiRunRow`.
    public static func row(_ job: WikiJob, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> WikiRunRow {
        let kind = WikiRunsCopy.kind(job.kind, l10n: l10n)
        let ago = { (iso: String) in WikiHealthLogic.ago(iso, now: now, l10n: l10n) }
        switch job.state {
        case .queued:
            var place: String?
            if job.attempts > 0, let next = job.nextAttemptAt, let start = RelativeTime.parse(next), start.timeIntervalSince(now) > 0 {
                place = WikiRunsCopy.retryingIn(duration(start.timeIntervalSince(now), l10n: l10n), l10n: l10n)
            } else if let ahead = job.ahead {
                place = ahead == 0 ? WikiRunsCopy.nextInLine(l10n) : WikiRunsCopy.runsAhead(ahead, l10n: l10n)
            }
            return WikiRunRow(kind: kind, mark: .warn, tone: .warn, state: WikiRunsCopy.queued(l10n),
                              text: join([place, WikiRunsCopy.waited(duration(between(job.createdAt, now) ?? 0, l10n: l10n), l10n: l10n)]),
                              when: ago(job.createdAt))
        case .running:
            let progress: String
            if let counted = job.progress, let done = counted.done, let total = counted.total {
                if let step = counted.step {
                    progress = l10n.t(OrbitL10n.Wiki.runProgressStep, ["step": .text(step), "done": .number(done), "total": .number(total)])
                } else {
                    progress = l10n.t(OrbitL10n.Wiki.runProgressCount, ["done": .number(done), "total": .number(total)])
                }
            } else if job.calls.total > 0 {
                progress = WikiRunsCopy.callsEnded(job.calls.succeeded + job.calls.failed + job.calls.cancelled, of: job.calls.total, l10n: l10n)
            } else {
                progress = WikiRunsCopy.starting(l10n)
            }
            let next = job.nextCall.map { WikiRunsCopy.nextCall($0.ahead, waited: duration(between($0.enqueuedAt, now) ?? 0, l10n: l10n), l10n: l10n) }
            return WikiRunRow(kind: kind, mark: .spin, tone: .plain, state: WikiRunsCopy.running(l10n), text: join([progress, next]),
                              when: WikiRunsCopy.started(ago(job.startedAt ?? job.createdAt), l10n: l10n))
        case .waiting:
            return WikiRunRow(kind: kind, mark: .warn, tone: .warn,
                              state: job.waitingFor == "model" ? WikiRunsCopy.waitingModel(l10n) : WikiRunsCopy.waitingRunner(l10n),
                              text: duration(between(job.updatedAt, now) ?? 0, l10n: l10n),
                              when: WikiRunsCopy.started(ago(job.startedAt ?? job.createdAt), l10n: l10n))
        case .succeeded:
            let tokens = job.calls.inputTokens + job.calls.outputTokens
            let took = between(job.startedAt ?? job.createdAt, job.endedAt)
            return WikiRunRow(kind: kind, mark: .ok, tone: .plain, state: WikiRunsCopy.done(l10n),
                              text: join([WikiRunsCopy.calls(job.calls.total, l10n: l10n), tokens > 0 ? WikiRunsCopy.tokens(tokens, l10n: l10n) : nil,
                                          took.map { WikiRunsCopy.took(duration($0, l10n: l10n), l10n: l10n) }]),
                              when: ago(job.endedAt ?? job.updatedAt))
        case .failed:
            return WikiRunRow(kind: kind, mark: .error, tone: .error, state: WikiRunsCopy.failed(l10n),
                              text: join([firstLine(job.error) ?? WikiRunsCopy.noResult(l10n), job.calls.total > 0 ? WikiRunsCopy.calls(job.calls.total, l10n: l10n) : nil]),
                              when: ago(job.endedAt ?? job.updatedAt))
        case .cancelled, .unknown:
            return WikiRunRow(kind: kind, mark: .none, tone: .muted, state: WikiRunsCopy.cancelled(l10n), text: "",
                              when: ago(job.endedAt ?? job.updatedAt))
        }
    }

    /// What a maintenance run read of the repository, as a tag on its row — the web's `wikiRunTier`: `git`, `folder`
    /// or `sessions only`, and when it read the sessions alone, why. Nil for a run that names no tier: any other kind,
    /// or one before its probe.
    public static func tier(_ job: WikiJob, l10n: OrbitL10n = OrbitL10n(.en)) -> WikiRunTier? {
        guard let repo = job.repo else { return nil }
        let tier = WikiRunsCopy.tier(repo.tier, l10n: l10n)
        guard !tier.isEmpty else { return nil }
        switch repo.tier {
        case .git:    return WikiRunTier(tier: tier, tone: .plain, reason: nil)
        case .folder: return WikiRunTier(tier: tier, tone: .muted, reason: nil)
        default:
            let red = repo.tier == .wrongRepository || WikiRepoTier.reasonNeedsAttention(repo.reason)
            return WikiRunTier(tier: tier, tone: red ? .error : .warn, reason: repo.detail)
        }
    }

    /// The line under a run's call log — the web's `wikiRunFootText`.
    public static func foot(_ job: WikiJob, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let over = job.state == .succeeded || job.state == .failed || job.state == .cancelled
        var text = WikiRunsCopy.foot(job.calls.total, input: job.calls.inputTokens, output: job.calls.outputTokens, l10n: l10n)
        if !over { text += " \(WikiRunsCopy.soFar(l10n))" }
        if !job.requests.isEmpty, job.requests.count < job.calls.total { text += " · \(WikiRunsCopy.showingLast(job.requests.count, l10n: l10n))" }
        return text
    }

    /// A unit as the log names it: a uuid cut to its last eight characters (`wikiCallUnit`) — the end, not the start:
    /// op ids are time-ordered (v7), so every id made the same minute shares its first eight.
    public static func unit(_ unit: String) -> String {
        let uuid = #"^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$"#
        return unit.range(of: uuid, options: .regularExpression) != nil ? String(unit.suffix(8)) : unit
    }

    /// One row of a run's call log — the web's `wikiCallRow`.
    public static func callRow(_ call: WikiJobCall, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> WikiCallRow {
        let waitedFor = call.state == .queued ? between(call.enqueuedAt, now) : between(call.enqueuedAt, call.startedAt)
        let ranFor: Double? = call.state == .running
            ? between(call.startedAt, now)
            : (call.startedAt != nil && call.endedAt != nil ? between(call.startedAt, call.endedAt) : nil)
        let waited = waitedFor.map { duration($0, l10n: l10n) } ?? WikiRunsCopy.noValue
        let ran = call.state == .queued || ranFor == nil ? WikiRunsCopy.noValue : duration(ranFor ?? 0, l10n: l10n)
        let tokens: String
        if let input = call.inputTokens, let output = call.outputTokens {
            tokens = WikiRunsCopy.callTokens(input, output, l10n: l10n)
        } else {
            tokens = WikiRunsCopy.noValue
        }
        let state: String
        let tone: WikiCallRow.Tone
        switch call.state {
        case .queued:
            state = call.ahead.map { WikiRunsCopy.callAhead($0, l10n: l10n) } ?? WikiRunsCopy.callQueued(l10n)
            tone = .warn
        case .running:
            state = WikiRunsCopy.callRunning(l10n)
            tone = .run
        case .succeeded:
            state = WikiRunsCopy.callDone(l10n)
            tone = .ok
        case .failed:
            state = WikiRunsCopy.callFailed(l10n)
            tone = .error
        case .cancelled, .unknown:
            state = WikiRunsCopy.callCancelled(l10n)
            tone = .muted
        }
        let line = join([
            waited != WikiRunsCopy.noValue ? WikiRunsCopy.waited(waited, l10n: l10n) : nil,
            ran != WikiRunsCopy.noValue ? WikiRunsCopy.ran(ran, l10n: l10n) : nil,
            tokens != WikiRunsCopy.noValue ? l10n.t(OrbitL10n.Wiki.callTokensLine, ["tokens": .text(tokens)]) : nil,
        ])
        return WikiCallRow(call: "\(call.step) · \(unit(call.unit))", state: state,
                           retries: call.attempts > 0 ? WikiRunsCopy.retries(call.attempts, l10n: l10n) : nil, tone: tone,
                           waited: waited, ran: ran, tokens: tokens, line: line,
                           error: call.state == .succeeded || call.state == .cancelled ? nil : firstLine(call.error))
    }
}
