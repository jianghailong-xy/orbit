import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

public enum APIError: Error, Equatable {
    case http(status: Int, body: String?)
    case unauthorized
    case invalidResponse
    case notConfigured
}

/// Async REST client for the Orbit control plane (`/api`). Short-lived JWT bearer; on a 401 it makes
/// one single-flight `POST /auth/refresh` (via the shared `SessionRefresher`) and retries the request
/// once. `.unauthorized` surfaces only when that refresh fails — the app then prompts re-login.
///
/// Uses `dataTask` + a continuation rather than `data(for:)` so it compiles on Linux
/// Foundation too; the surface is plain `async`/`await`.
public final class APIClient: @unchecked Sendable {
    /// Longest string the server keeps inside a tool call/result before clipping it to a preview
    /// and marking the event `truncated`. A folded tool card shows a dozen lines, so ~2KB is
    /// already more than it can display; the whole payload is refetched per card from `eventFull`
    /// when the user expands it. Sent on both the page fetch and the SSE so a card looks the same
    /// whichever way it arrived. Web parity: `MAX_EVENT_PAYLOAD`.
    public static let maxEventPayload = 2048

    /// `X-Orbit-Client: ios/1.2.3`, sent on every request. The server records one row per
    /// (user, client kind) so "is anything still in the field older than X?" is a query rather
    /// than a guess before a wire format changes — a TestFlight build from last month upgrades
    /// when its owner decides to, and nothing else on the server can see it. Runners are excluded
    /// (their `version` already rides the heartbeat). Web parity: `x-orbit-client` in `api.ts`.
    ///
    /// One constant covers both apps: iOS builds this same OrbitKit from `../macos/OrbitKit`.
    private static let clientHeader: String = {
        #if os(iOS)
        let kind = "ios"
        #else
        let kind = "macos"
        #endif
        let version = Bundle.main.infoDictionary?["CFBundleShortVersionString"] as? String
        return "\(kind)/\(version ?? "unknown")"
    }()

    /// `X-Orbit-Device: iphone` or `ipad` from the iOS app, nil from the Mac. The server records it
    /// with the turns this device sends (apiserver sessions/turn-sender-client.ts), so `orbit` in a
    /// terminal can say "· from iPad" rather than "· from iPhone". Read from the hardware model
    /// (`hw.machine`, or the simulated one), which needs no main actor as `UIDevice` does.
    static let deviceHeader: String? = {
        #if os(iOS)
        var model = ProcessInfo.processInfo.environment["SIMULATOR_MODEL_IDENTIFIER"] ?? ""
        if model.isEmpty {
            var size = 0
            sysctlbyname("hw.machine", nil, &size, nil, 0)
            var bytes = [UInt8](repeating: 0, count: size)
            sysctlbyname("hw.machine", &bytes, &size, nil, 0)
            model = String(decoding: bytes.prefix { $0 != 0 }, as: UTF8.self)
        }
        return model.hasPrefix("iPad") ? "ipad" : "iphone"
        #else
        return nil
        #endif
    }()

    /// Which account a request acts in (docs/team-design.md §3). Absent, it is the person's own.
    public static let accountHeader = "X-Orbit-Account"

    public let baseURL: URL
    /// The account every request of this client acts in. Read once: a switch of account makes new clients, so nothing
    /// asked before it can be answered from, or written to, the account switched to.
    public let account: String?
    private let tokenStore: TokenStore
    private let session: URLSession
    private let encoder: JSONEncoder
    private let decoder: JSONDecoder

    /// A client of the account the app is in now.
    public convenience init(baseURL: URL, tokenStore: TokenStore, session: URLSession = .orbitREST) {
        self.init(baseURL: baseURL, tokenStore: tokenStore, account: tokenStore.actingAccount(for: baseURL), session: session)
    }

    /// A client of one named account, or with nil of the person's own, whichever the app is in.
    public init(baseURL: URL, tokenStore: TokenStore, account: String?, session: URLSession = .orbitREST) {
        self.baseURL = baseURL
        self.account = account
        self.tokenStore = tokenStore
        self.session = session
        self.encoder = JSONEncoder()
        self.decoder = JSONDecoder()
    }

    // MARK: auth

    public func setupStatus() async throws -> SetupStatus {
        try await get("auth/setup-status")
    }

    public func login(email: String, password: String) async throws -> LoginResponse {
        let res: LoginResponse = try await post("auth/login", body: LoginRequest(email: email, password: password))
        try keepSession(res)
        return res
    }

    /// The ways this server signs people in (`GET /auth/methods`, docs/google-sign-in-design.md §6).
    /// A server from before Google sign-in has no such route and answers 404: password only.
    public func signInMethods() async throws -> SignInMethods {
        do {
            return try await get("auth/methods")
        } catch APIError.http(404, _) {
            return .passwordOnly
        }
    }

    /// Trade the ticket a Google sign-in brought back, with the verifier only this app holds, for a
    /// session (`POST /auth/google/exchange`, §4.3). The answer is `login`'s, and kept the same way.
    public func exchangeGoogleTicket(_ ticket: String, codeVerifier: String) async throws -> LoginResponse {
        let res: LoginResponse = try await post("auth/google/exchange",
                                                body: GoogleExchangeRequest(ticket: ticket, codeVerifier: codeVerifier))
        try keepSession(res)
        return res
    }

    /// Sign in with Apple (`POST /auth/apple`): the server verifies Apple's identity token and answers
    /// what `login` answers, kept the same way.
    public func signInWithApple(_ request: AppleSignInRequest) async throws -> LoginResponse {
        let res: LoginResponse = try await post("auth/apple", body: request)
        try keepSession(res)
        return res
    }

    /// Store a new session's tokens, then read them back: the store can drop a write without saying
    /// so (see `TokenNotStoredError`), and half a session — an access token with no refresh token —
    /// would fail later just as silently.
    private func keepSession(_ res: LoginResponse) throws {
        tokenStore.setToken(res.accessToken, for: baseURL)
        tokenStore.setRefreshToken(res.refreshToken, for: baseURL)
        guard tokenStore.token(for: baseURL) == res.accessToken,
              tokenStore.refreshToken(for: baseURL) == res.refreshToken else {
            tokenStore.setToken(nil, for: baseURL)
            tokenStore.setRefreshToken(nil, for: baseURL)
            throw TokenNotStoredError()
        }
    }

    /// Trade the stored refresh token for a fresh access token, through the same single-flight refresh
    /// a REST call's 401 takes. For the control-plane stream, which is not a REST call: its 401 asks
    /// for this and connects again. False when there is no fresh token now — the refresh token is
    /// gone or refused, or the server could not be reached.
    public func refreshSession() async -> Bool {
        let refresher = await SessionRefresherRegistry.shared.refresher(
            baseURL: baseURL, tokenStore: tokenStore, session: session)
        return await refresher.refresh()
    }

    /// Revoke a refresh token server-side on sign-out. Best-effort (`try?`); takes the token
    /// explicitly so the caller can clear local storage immediately without racing this call.
    public func revokeRefreshToken(_ refreshToken: String) async {
        _ = try? await postRaw("auth/logout", body: RefreshRequest(refreshToken: refreshToken))
    }

    public func me() async throws -> User { try await get("users/me") }
    public func updatePreferences(_ req: UpdatePreferencesRequest) async throws -> User {
        try await patch("users/me/preferences", body: req)
    }
    /// Rename the signed-in account; answers with the account as `me` reads it.
    public func updateProfile(_ req: UpdateProfileRequest) async throws -> User {
        try await patch("users/me", body: req)
    }
    /// Set the account's profile photo (`PUT /users/me/avatar`, multipart `file`): a square JPEG the
    /// app has already cropped and scaled. Answers with the account, whose `avatarUpdatedAt` is then
    /// the new photo's version.
    public func setAvatar(jpeg: Data) async throws -> User {
        let boundary = "orbit.\(UUID().uuidString)"
        var req = try makeRequest("users/me/avatar", method: "PUT", body: Optional<Empty>.none)
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        req.httpBody = Multipart.body(boundary: boundary, fieldName: "file", filename: "avatar.jpg",
                                      mimeType: "image/jpeg", fileData: jpeg)
        return try decoder.decode(User.self, from: try await send(req))
    }
    /// Remove the account's profile photo (`DELETE /users/me/avatar`); answers with the account.
    public func removeAvatar() async throws -> User { try await delete("users/me/avatar") }
    /// Delete the account signed in (`DELETE /users/me`): closed at once — signed out everywhere — and
    /// its content erased by the answer's `purgeBy`. The caller signs out after.
    public func deleteAccount() async throws -> AccountClosed { try await delete("users/me") }
    /// The account's profile photo, as its bytes (`GET /users/me/avatar`). Bearer-guarded, so the
    /// app fetches it and draws it itself.
    public func avatar() async throws -> Data {
        try await send(makeRequest("users/me/avatar", method: "GET", body: Optional<Empty>.none))
    }
    public func changePassword(_ req: ChangePasswordRequest) async throws {
        _ = try await postRaw("auth/change-password", body: req)
    }

    // MARK: push notifications (iOS)

    /// Register this device's APNs token so the server can push "needs your reply" alerts.
    public func registerDeviceToken(_ req: DeviceTokenRequest) async throws {
        _ = try await postRaw("push/register", body: req)
    }

    public func updateDeviceLocale(token: String, locale: UiLanguage) async throws {
        _ = try await send(makeRequest("push/locale", method: "PATCH",
                                       body: ["platform": "ios", "token": token, "locale": locale.rawValue]))
    }

    /// Drop this device's token on sign-out so it stops receiving pushes. Best-effort; like
    /// `revokeRefreshToken` it takes its credential — the signed-out session's access token —
    /// explicitly, so the caller can clear local storage at once. A 401 is not refreshed: by then the
    /// store may hold the next sign-in's session, whose registration this must not touch.
    public func unregisterDeviceToken(token: String, accessToken: String) async {
        guard var req = try? makeRequest("push/unregister", method: "POST", body: ["token": token]) else { return }
        req.setValue("Bearer \(accessToken)", forHTTPHeaderField: "Authorization")
        _ = try? await rawResponse(req, cancellationAware: false)
    }

    // MARK: sessions

    /// List one canonical lifecycle scope. During a rolling upgrade, retry the legacy query spelling
    /// if the new one is rejected. Older servers silently treat unknown Completed/Trash values as
    /// Open, so a response holding rows of another scope also triggers the fallback. An empty one is
    /// an answer: a project with nothing completed is common, and asking again under the old
    /// spelling only doubled that read, on every poll. (A pre-Completed server with nothing Open
    /// answers an empty list for Completed too, and keeps it.)
    ///
    /// Completed, Trash and All always carry a `limit` — `limit`, or a workspace page
    /// (``SessionListPage/size``) when none is given: the server builds those lists whole on every
    /// read, and the whole history of a large account took a minute to build. Open sends one only
    /// when asked; its whole read is versioned.
    public func listSessions(view: SessionView = .open,
                             runnerId: String? = nil, workspaceId: String? = nil, projectId: String? = nil,
                             includeLanding: Bool = false, limit: Int? = nil,
                             scope: WorkScope = .mine) async throws -> [Session] {
        let limit = view == .open ? limit : (limit ?? SessionListPage.size)
        do {
            let sessions = try await listSessions(queryValue: view.queryValue, runnerId: runnerId,
                                                  workspaceId: workspaceId, projectId: projectId,
                                                  includeLanding: includeLanding, limit: limit, scope: scope)
            let matchesScope: Bool
            if view == .open {
                matchesScope = true
            } else if view == .all {
                matchesScope = sessions.allSatisfy { $0.effectiveLifecycleState != .trash }
            } else if let expected = view.lifecycleState {
                matchesScope = sessions.allSatisfy { $0.effectiveLifecycleState == expected }
            } else {
                matchesScope = true
            }
            if matchesScope {
                return sessions
            }
        } catch APIError.http(let status, _) where [400, 404, 422].contains(status) {
            // Fall through to the compatibility request.
        }
        return try await listSessions(queryValue: view.legacyQueryValue, runnerId: runnerId,
                                      workspaceId: workspaceId, projectId: projectId,
                                      includeLanding: includeLanding, limit: limit, scope: scope)
    }

    /// One page of a workspace's list, or of one folder's with `folderId`, as top-level entries
    /// (`GET /sessions/listing`, ``SessionListingPage``). Pass a page's `next` back as `after` for the
    /// one that follows. `view` is Open, Completed or All: the server answers 400 to Trash.
    public func sessionListing(workspaceId: String, view: SessionView, scope: WorkScope = .mine, folderId: String? = nil,
                               limit: Int = SessionListPage.size, after: String? = nil) async throws -> SessionListingPage {
        var q = [URLQueryItem(name: "workspaceId", value: workspaceId),
                 URLQueryItem(name: "view", value: view.queryValue)]
        if let folderId { q.append(URLQueryItem(name: "folderId", value: folderId)) }
        q.append(URLQueryItem(name: "limit", value: String(limit)))
        if let after { q.append(URLQueryItem(name: "after", value: after)) }
        if scope == .team { q.append(Self.teamScope) }
        return try await get("sessions/listing", query: q)
    }

    /// Where a workspace list's project rows go (`GET /sessions/project-placement`), for the projects
    /// `projectIds` names, in `view` (Trash is read as Open, as the web reads it). See
    /// ``ProjectPlacement``. An empty list asks nothing.
    public func projectPlacement(view: SessionView, projectIds: [String]) async throws -> [ProjectPlacement] {
        guard !projectIds.isEmpty else { return [] }
        let scope = view == .trash ? SessionView.open : view
        struct Answer: Decodable { let projects: [ProjectPlacement] }
        let answer: Answer = try await get("sessions/project-placement",
                                           query: [URLQueryItem(name: "view", value: scope.queryValue),
                                                   URLQueryItem(name: "projectIds", value: projectIds.joined(separator: ","))])
        return answer.projects
    }

    /// How many rows `GET /sessions?view=<view>&limit=1` answers: 0 or 1. The welcome card's read of
    /// whether an account has ever had a session (docs/mocks/new-user-onboarding, board 03 rule 1), the
    /// web's `useNewAccount`. Rows are counted, never decoded: an answer that isn't an array throws.
    public func sessionRowCount(view: SessionView) async throws -> Int {
        let rows: [AnyRow] = try await get("sessions", query: [URLQueryItem(name: "view", value: view.queryValue),
                                                               URLQueryItem(name: "limit", value: "1")])
        return rows.count
    }

    /// Any one element of a JSON array, whatever it holds.
    private struct AnyRow: Decodable {
        init(from decoder: Decoder) throws {}
    }

    private func listSessions(queryValue: String, runnerId: String?, workspaceId: String?, projectId: String?,
                              includeLanding: Bool, limit: Int?, scope: WorkScope) async throws -> [Session] {
        var q = [URLQueryItem(name: "view", value: queryValue)]
        if let runnerId { q.append(URLQueryItem(name: "runnerId", value: runnerId)) }
        if let workspaceId { q.append(URLQueryItem(name: "workspaceId", value: workspaceId)) }
        if let projectId { q.append(URLQueryItem(name: "projectId", value: projectId)) }
        if let limit { q.append(URLQueryItem(name: "limit", value: String(limit))) }
        // The project sessions page's own widening (§2.9 LS6): LANDING rows ride along, with the
        // subject summary their Landings group is folded from. Only ever with a project.
        if includeLanding, projectId != nil {
            q.append(URLQueryItem(name: "includeLanding", value: "1"))
        }
        if scope == .team { q.append(Self.teamScope) }
        return try await get("sessions", query: q)
    }

    /// The Open list, asked against the tag of the copy already held: nil when the server answers
    /// 304 — unchanged — otherwise the list and its new tag. It is the app's largest response, and
    /// most polls of a quiet account get it back byte for byte. A server that turns the query down
    /// gets the compatible unconditional read, with no tag.
    public func listOpenSessions(ifNoneMatch etag: String?) async throws -> (sessions: [Session], etag: String?)? {
        var req = try makeRequest("sessions", method: "GET",
                                  query: [URLQueryItem(name: "view", value: SessionView.open.queryValue)],
                                  body: Optional<Empty>.none)
        if let etag { req.setValue(etag, forHTTPHeaderField: "If-None-Match") }
        do {
            let (data, response) = try await sendResponse(req)
            if response.statusCode == 304 { return nil }
            return (try decoder.decode([Session].self, from: data), response.value(forHTTPHeaderField: "ETag"))
        } catch APIError.http(let status, _) where [400, 404, 422].contains(status) {
            return (try await listSessions(view: .open), nil)
        }
    }

    /// The Open list as a delta against `cursor` — what changed since the list the server sent
    /// under it (`OpenListRead`). An empty cursor asks for the whole list and a first cursor. While
    /// anything runs the list changes between almost every two polls, so the 304 above rarely
    /// helps; this sends the rows that moved instead of all of them. nil when the server turns the
    /// query down, which the caller answers with the conditional full read.
    public func listOpenSessions(since cursor: String) async throws -> OpenListRead? {
        let req = try makeRequest("sessions", method: "GET",
                                  query: [URLQueryItem(name: "view", value: SessionView.open.queryValue),
                                          URLQueryItem(name: "since", value: cursor)],
                                  body: Optional<Empty>.none)
        do {
            return try OpenListRead.decode(try await send(req), with: decoder)
        } catch APIError.http(let status, _) where [400, 404, 422].contains(status) {
            return nil
        }
    }

    public func session(_ id: String) async throws -> Session { try await get("sessions/\(id)") }

    // MARK: a session's Settings panel (docs/mocks/session-settings)

    /// The same `GET /sessions/:id`, read for what the Settings panel shows beyond the session row:
    /// `settings`, `usage`, `engineVersion`, the working directory and the assigned runner.
    public func sessionSettingsDetail(_ id: String) async throws -> SessionSettingsDetail {
        try await get("sessions/\(id)")
    }

    /// `PATCH /sessions/:id/settings`: only the fields set are sent; answers the settings as they now stand.
    public func patchSessionSettings(_ id: String, _ body: SessionSettingsPatch) async throws -> SessionSettingsValues {
        try await patch("sessions/\(id)/settings", body: body)
    }

    /// `POST /sessions/:id/restart`: reload the live engine with the session's env once the turn in
    /// flight (if any) ends. Refused 409 `ENGINE_NOT_RUNNING` once the engine has ended.
    public func restartSession(_ id: String) async throws -> SessionRestartResponse {
        try await post("sessions/\(id)/restart", body: Optional<Empty>.none)
    }

    /// `POST /sessions/:id/start-anyway`: let a session Keep Free holds start below its runner's floor
    /// (web `startAnyway`). People only: refused with a reason when nothing holds it there any more.
    public func startAnyway(_ id: String) async throws {
        _ = try await postRaw("sessions/\(id)/start-anyway", body: Optional<Empty>.none)
    }

    /// `POST /sessions/:id/run-now`: start the oldest turn a full runner, run or batch holds, over the
    /// limit, this turn only (web `runQueuedSessionNow`, docs/mocks/queued-run-now). People only.
    public func runNow(_ id: String) async throws {
        _ = try await postRaw("sessions/\(id)/run-now", body: Optional<Empty>.none)
    }

    /// One session request as it stands now — the state a request card shows (`SessionRequestView`).
    public func sessionRequest(_ id: String) async throws -> SessionRequestView {
        try await get("session-requests/\(id)")
    }

    /// Per-workspace Open-session tallies used by the runner page's workspace rows.
    public func sessionCounts() async throws -> [WorkspaceSessionCounts] {
        try await get("sessions/counts")
    }

    /// Cross-scope session search for the ⌘K palette — spans every agent, runner and lifecycle
    /// scope (Open, Completed, Trash) and reaches into conversation text, none of which
    /// `listSessions` can do. An empty `q` is a real request, answered with recents.
    public func searchSessions(q: String, limit: Int = 20) async throws -> SessionSearchResponse {
        try await get("sessions/search", query: [
            URLQueryItem(name: "q", value: q),
            URLQueryItem(name: "limit", value: String(limit)),
        ])
    }

    /// Find within one session's entire persisted history (`GET /sessions/:id/events/search`, web
    /// parity: `sessionEventSearchQuery`). Returns hits newest-first with collapsed snippets.
    public func searchSessionEvents(sessionID: String, q: String, limit: Int = 200) async throws -> EventSearchResponse {
        try await get("sessions/\(sessionID)/events/search", query: [
            URLQueryItem(name: "q", value: q),
            URLQueryItem(name: "limit", value: String(limit)),
        ])
    }

    /// GET /sessions/:id decoded to the worktree-status-bar detail (branch, changedFiles, merge /
    /// commit status, targets). Same endpoint as `session(_:)`, but decodes the richer worktree
    /// fields the list-shaped `Session` drops.
    public func sessionDetail(_ id: String) async throws -> SessionDetail { try await get("sessions/\(id)") }

    /// A page of a session's persisted events for tail-first loading (web parity): `tail=N` returns
    /// the newest N (initial paint — open a long session at the latest message instead of replaying
    /// its whole history over SSE), `before=<seq>&limit=N` the N events just older than a seq
    /// (scroll-up). Events come back chronological (seq ascending). `timeout` is the narrow
    /// exception to the session default — see `makeRequest`.
    public func eventPage(sessionID: String, tail: Int? = nil,
                          before: Int? = nil, limit: Int? = nil,
                          timeout: TimeInterval? = nil) async throws -> EventPage {
        var q: [URLQueryItem] = []
        if let tail { q.append(URLQueryItem(name: "tail", value: String(tail))) }
        if let before { q.append(URLQueryItem(name: "before", value: String(before))) }
        if let limit { q.append(URLQueryItem(name: "limit", value: String(limit))) }
        q.append(URLQueryItem(name: "maxPayload", value: String(APIClient.maxEventPayload)))
        return try await get("sessions/\(sessionID)/events/page", query: q, timeout: timeout)
    }

    /// The page of a session's history around one target — a turn, event, tool call, server
    /// `TimelineMarker` id (`<kind>:<refId>`), or ISO 8601 timestamp — for a link or pre-window
    /// waiting-capsule jump (`SessionRecordLink`, `TimelineMarker`). The page carries `markers`
    /// projected for its time slice, names the `anchor` the target resolved to, and carries cursors
    /// each way. A target not in this session is a 404. Web parity: `getSessionEventPageAround`.
    public func eventPageAround(sessionID: String, record: String, limit: Int? = nil,
                                timeout: TimeInterval? = nil) async throws -> EventPage {
        var q = [URLQueryItem(name: "around", value: record)]
        if let limit { q.append(URLQueryItem(name: "limit", value: String(limit))) }
        q.append(URLQueryItem(name: "maxPayload", value: String(APIClient.maxEventPayload)))
        return try await get("sessions/\(sessionID)/events/page", query: q, timeout: timeout)
    }

    /// The page just newer than a seq (`after=<seq>&limit=N`): how a window opened at a record pages
    /// back down to the latest message, the mirror of `before=` — and, in the console's reconnect
    /// catch-up, how a gap is closed over compressed REST pages instead of the SSE replay. Web
    /// parity: `getSessionEventPageAfter`.
    public func eventPageAfter(sessionID: String, after: Int, limit: Int? = nil,
                               timeout: TimeInterval? = nil) async throws -> EventPage {
        var q = [URLQueryItem(name: "after", value: String(after))]
        if let limit { q.append(URLQueryItem(name: "limit", value: String(limit))) }
        q.append(URLQueryItem(name: "maxPayload", value: String(APIClient.maxEventPayload)))
        return try await get("sessions/\(sessionID)/events/page", query: q, timeout: timeout)
    }

    /// One event's untrimmed payload (GET /sessions/:id/events/:seq/full) — fetched when the user
    /// expands a card that arrived `truncated`, so a big Read output or Write body crosses the
    /// network only if someone actually opens it. Web parity: `getSessionEventFull`.
    public func eventFull(sessionID: String, seq: Int) async throws -> RunEvent {
        try await get("sessions/\(sessionID)/events/\(seq)/full")
    }

    /// The session's complete background-shell list (GET /sessions/:id/background): every
    /// Bash(run_in_background) it ever launched, with output recovered from the agent's Read polls,
    /// derived server-side over ALL persisted events. Seeds the tray with the full history the loaded
    /// event window can't hold (older launches) — and the output for agent shells whose live tail is
    /// broadcast-only (never persisted). Live SSE `background_*` events then overlay this. Web parity:
    /// `getBackgroundShells` merged with the live-derived overlay in BackgroundShellsTray.
    public func backgroundShells(sessionID: String) async throws -> [BgShellDTO] {
        try await get("sessions/\(sessionID)/background")
    }

    /// The newest lines of one bg_run job's output (GET /sessions/:id/background/jobs/:jobId/tail, at
    /// most 40), read by the runner hosting it just now: what a running Job card shows (R2). A 404/409
    /// says it cannot be read (a runner too old, output gone); a 503/504 that the runner is away for now.
    /// Web parity: `getBackgroundJobTail`.
    public func backgroundJobTail(sessionID: String, jobID: String) async throws -> BackgroundJobTail {
        try await get("sessions/\(sessionID)/background/jobs/\(jobID)/tail")
    }

    /// The owner's stop of one running bg_run job (POST /sessions/:id/background/jobs/:jobId/stop): its
    /// end arrives as the job's terminal report, killed with the reason `stopped_by_owner` (R3). Web
    /// parity: `stopBackgroundJob`.
    @discardableResult
    public func stopBackgroundJob(sessionID: String, jobID: String) async throws -> BackgroundJobStop {
        try await postEmpty("sessions/\(sessionID)/background/jobs/\(jobID)/stop")
    }

    /// The session's SubAgent runs, oldest first (GET /sessions/:id/subagents): what each `delegate`
    /// call's block shows beside it — tier, model, Why, time and cost (docs/subagent-design.md §6.4).
    public func sessionSubagents(sessionID: String) async throws -> [SubagentRunView] {
        try await get("sessions/\(sessionID)/subagents")
    }

    /// Stop a queued or running SubAgent run of this session (POST /sessions/:id/subagents/:runId/stop).
    public func stopSubagentRun(sessionID: String, runID: String) async throws {
        _ = try await send(makeRequest("sessions/\(sessionID)/subagents/\(runID)/stop",
                                       method: "POST", body: Optional<Empty>.none))
    }

    /// The session's Orbit workflows, oldest first (GET /sessions/:id/workflows): what each
    /// `mcp__orbit__workflow` call's block shows — its phases, counts, cost and how it ended.
    public func sessionWorkflows(sessionID: String) async throws -> [WorkflowRunView] {
        try await get("sessions/\(sessionID)/workflows")
    }

    /// The tasks this session's agent created, as its "Tasks created here" card draws them
    /// (`SessionCreatedTasks`): rows already in the card's order, a replaced task already drawn as
    /// the one that took it over. `limit` caps `items` and nothing else — nil leaves it to the
    /// server (20, at most 50). Another account's session is a 404, like a missing one.
    public func sessionCreatedTasks(sessionID: String, limit: Int? = nil) async throws -> SessionCreatedTasks {
        try await get("sessions/\(sessionID)/created-tasks",
                      query: limit.map { [URLQueryItem(name: "limit", value: String($0))] } ?? [])
    }

    /// Ended with its caller: a first message that waited out its answer deadline (`UserBubble.answerTimeout`)
    /// takes the HTTP request with it, and the server answers Retry's repeat of its `clientRequestId` with the
    /// session the first made.
    public func createSession(_ req: CreateSessionRequest) async throws -> Session {
        try await postCancellable("sessions", body: req)
    }

    /// Start (or return) the server-owned repair conversation attached to a merge recovery.
    public func createMergeRepair(sessionID: String, preparePR: Bool = false) async throws -> Session {
        try await post("sessions/\(sessionID)/merge-repair", body: MergeRepairRequest(preparePR: preparePR))
    }

    public func sendTurn(sessionID: String, _ req: SessionTurnRequest) async throws -> TurnAccepted {
        try await postCancellable("sessions/\(sessionID)/turns", body: req)
    }

    /// The user turns no transcript event draws yet, oldest first, each with its `placement`: the
    /// accepted head a runner has taken but not echoed, the turns queued behind it, and steers. They
    /// have no replayable event, so opening/reconnecting a console fetches them explicitly.
    ///
    /// The `active` view, not the bare one: that one is the queue alone and leaves the accepted head
    /// out, so a turn vanished from this end between the runner taking it and its echo — a resumed
    /// run's brief behind a busy runner was a blank pane until it ran. The bare view stays as it is
    /// for the clients already installed. Web parity: `listQueuedTurns`.
    public func queuedTurns(sessionID: String) async throws -> [QueuedTurnInfo] {
        try await get("sessions/\(sessionID)/turns", query: [URLQueryItem(name: "view", value: "active")])
    }

    /// Stop the turn the session is running. `stopBackgroundWork` is the composer's Stop and only
    /// that: it also ends the background work the session left running (see `SessionStopRequest`).
    /// Omitted, this is a bodyless interrupt — nothing killed, the engine and its conversation
    /// left standing.
    public func interrupt(sessionID: String, stopBackgroundWork: Bool = false) async throws {
        let body: SessionStopRequest? = stopBackgroundWork ? SessionStopRequest() : nil
        _ = try await postRaw("sessions/\(sessionID)/interrupt", body: body)
    }

    /// Stop the running turn and queue the follow-up in the SAME request (`SessionInterruptRequest`).
    /// The reply names the turn the follow-up was filed as — an ordinary queued `message`, never a
    /// steer. Accepting it is not a claim the engine stopped: the transcript's `interrupt` event is.
    public func interruptAndSend(sessionID: String, _ req: SessionInterruptRequest) async throws -> TurnAccepted {
        try await postCancellable("sessions/\(sessionID)/interrupt", body: req)
    }

    // Lifecycle: gracefully end (settles CANCELLED but stays dormant/resumable), move between
    // Open/Completed/Trash, and permanently purge. Canonical transport names are attempted first;
    // the pre-Completed aliases remain a narrow compatibility fallback.
    public func endSession(_ id: String) async throws { _ = try await postRaw("sessions/\(id)/end", body: Optional<Empty>.none) }
    public func completeSession(_ id: String, withdrawPendingQuestions: Bool = false) async throws {
        if withdrawPendingQuestions {
            _ = try await postRaw("sessions/\(id)/complete", body: ["withdrawPendingQuestions": true])
            return
        }
        do {
            _ = try await postRaw("sessions/\(id)/complete", body: Optional<Empty>.none)
        } catch APIError.http(let status, _) where status == 404 || status == 405 {
            _ = try await postRaw("sessions/\(id)/archive", body: Optional<Empty>.none)
        }
    }
    /// Complete on a DONE or CANCELLED project's row (docs/session-list-projects-design.md §3.6): its
    /// coordinator and its members still in Open, in every workspace, move to Completed together.
    /// Answers how many moved; an OPEN project is refused 409 PROJECT_STILL_OPEN.
    public func completeProjectSessions(_ projectID: String) async throws -> Int {
        struct Completed: Decodable { let completed: Int }
        let data = try await postRaw("projects/\(projectID)/sessions/complete", body: Optional<Empty>.none)
        return try decoder.decode(Completed.self, from: data).completed
    }
    public func restoreSession(_ id: String) async throws { _ = try await postRaw("sessions/\(id)/restore", body: Optional<Empty>.none) }
    /// A missing route means sandbox support is off. The caller stops polling this server.
    public func sessionSandboxes(_ sessionID: String) async throws -> [SessionSandbox]? {
        do {
            let rows: [SessionSandbox] = try await getCancellable("sandboxes", query: [
                URLQueryItem(name: "runsForSessionId", value: sessionID)
            ])
            return SessionSandbox.ordered(rows, for: sessionID)
        } catch APIError.http(status: 404, body: _) {
            return nil
        }
    }

    public func stopSandbox(_ id: String) async throws {
        let _: SessionSandbox = try await postEmpty("sandboxes/\(id)/stop")
    }

    /// Every sandbox this account has had, newest first, a deleted one included (Settings → Sandboxes, §9).
    public func accountSandboxes() async throws -> [AccountSandbox] {
        try await get("sandboxes/account")
    }

    /// Cursor-paginated account sandboxes (`GET /sandboxes/account/page`, Settings → Sandboxes, §9).
    public func accountSandboxesPage(
        cursor: String? = nil,
        limit: Int? = nil,
        scope: String? = nil,
        month: String? = nil,
        kind: SandboxOS? = nil
    ) async throws -> AccountSandboxPage {
        var query: [URLQueryItem] = []
        if let cursor, !cursor.isEmpty { query.append(URLQueryItem(name: "cursor", value: cursor)) }
        if let limit { query.append(URLQueryItem(name: "limit", value: String(limit))) }
        if let scope, !scope.isEmpty { query.append(URLQueryItem(name: "scope", value: scope)) }
        if let month, !month.isEmpty { query.append(URLQueryItem(name: "month", value: month)) }
        if let kind { query.append(URLQueryItem(name: "kind", value: kind.rawValue)) }
        let page: AccountSandboxPage = try await get("sandboxes/account/page", query: query)
        // An older apiserver ignores `kind` and answers every type: never those rows, or their count, as one type's.
        if let kind, page.kind != kind.rawValue { throw APIError.invalidResponse }
        return page
    }

    /// This account's core-hours, per calendar month, per day and per sandbox (Settings → Sandboxes, §9): days and
    /// months in this device's time zone.
    public func sandboxUsage() async throws -> SandboxUsage {
        try await get("sandboxes/usage", query: [URLQueryItem(name: "tz", value: TimeZone.current.identifier)])
    }

    /// One sandbox's history, oldest first: created, each stop and wake, a failure, its delete (Settings → Sandboxes, §9).
    public func sandboxHistory(_ id: String) async throws -> [SandboxEvent] {
        try await get("sandboxes/\(id)/history")
    }

    /// Permanently delete a sandbox and its kept disk (Settings → Sandboxes, §9).
    public func deleteSandbox(_ id: String) async throws {
        try await deleteRaw("sandboxes/\(id)")
    }

    // MARK: - Sandbox previews (`POST /sandboxes/:id/expose`, `/unexpose`, `/previews/grant`)

    public func exposeSandbox(_ id: String, port: Int, visibility: String? = nil) async throws -> SandboxPreview {
        struct Body: Encodable { let port: Int; let visibility: String? }
        struct Reply: Decodable { let preview: SandboxPreview }
        let reply: Reply = try await post("sandboxes/\(id)/expose", body: Body(port: port, visibility: visibility))
        return reply.preview
    }

    public func unexposeSandbox(_ id: String, port: Int) async throws {
        struct Body: Encodable { let port: Int }
        _ = try await postRaw("sandboxes/\(id)/unexpose", body: Body(port: port))
    }

    public func grantPreview(host: String, rt: String = "/") async throws -> PreviewGrantResponse {
        struct Body: Encodable { let host: String; let rt: String }
        return try await post("previews/grant", body: Body(host: host, rt: rt))
    }

    // MARK: - Account billing (`GET /account/billing`, `/account/billing/entries`)

    public func accountBilling() async throws -> AccountBillingView {
        try await get("account/billing")
    }

    public func accountBillingEntries(before: String? = nil) async throws -> BillingEntryPage {
        var query: [URLQueryItem] = []
        if let before, !before.isEmpty { query.append(URLQueryItem(name: "before", value: before)) }
        return try await get("account/billing/entries", query: query)
    }

    // MARK: - Hosted apps / services (`GET /services`, `/services/usage`, lifecycle & config)

    public func listServices() async throws -> [HostedService] {
        try await get("services")
    }

    public func getService(_ id: String) async throws -> HostedService {
        try await get("services/\(id)")
    }

    public func serviceUsage() async throws -> SandboxUsage {
        try await get("services/usage", query: [URLQueryItem(name: "tz", value: TimeZone.current.identifier)])
    }

    public func serviceLogs(_ id: String, component: String? = nil, tail: Int? = nil) async throws -> ServiceLogsResult {
        var query: [URLQueryItem] = []
        if let component, !component.isEmpty { query.append(URLQueryItem(name: "component", value: component)) }
        if let tail { query.append(URLQueryItem(name: "tail", value: String(tail))) }
        return try await get("services/\(id)/logs", query: query)
    }

    public func startService(_ id: String) async throws -> HostedService {
        try await post("services/\(id)/start", body: EmptyObject())
    }

    public func stopService(_ id: String) async throws -> HostedService {
        try await post("services/\(id)/stop", body: EmptyObject())
    }

    public func restartService(_ id: String) async throws -> HostedService {
        try await post("services/\(id)/restart", body: EmptyObject())
    }

    public func rollbackService(_ id: String) async throws -> HostedService {
        try await post("services/\(id)/rollback", body: EmptyObject())
    }

    @discardableResult
    public func deleteService(_ id: String) async throws -> HostedService {
        try await delete("services/\(id)")
    }

    public func serviceBackups(_ id: String) async throws -> ServiceBackupList {
        try await get("services/\(id)/backups")
    }

    public func restoreService(_ id: String, backupId: String? = nil, at: String? = nil) async throws -> HostedService {
        struct Body: Encodable { let backupId: String?; let at: String? }
        return try await post("services/\(id)/restore", body: Body(backupId: backupId, at: at))
    }

    public func growServiceDisk(_ id: String, diskGiB: Int) async throws -> HostedService {
        struct Body: Encodable { let diskGiB: Int }
        return try await post("services/\(id)/disk", body: Body(diskGiB: diskGiB))
    }

    public func setServiceEnvironment(_ id: String, component: String, environment: [String: String]) async throws -> HostedService {
        struct Body: Encodable { let environment: [String: String] }
        let safeComp = component.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? component
        return try await put("services/\(id)/components/\(safeComp)/environment", body: Body(environment: environment))
    }

    public func setServiceVisibility(_ id: String, visibility: String, untilTurnedOff: Bool = false) async throws -> HostedService {
        struct Body: Encodable { let visibility: String; let untilTurnedOff: Bool? }
        return try await post("services/\(id)/visibility", body: Body(visibility: visibility, untilTurnedOff: untilTurnedOff ? true : nil))
    }

    @discardableResult
    public func putServiceSecret(_ id: String, component: String, name: String, value: String) async throws -> ServiceSecretMetadata {
        struct Body: Encodable { let value: String }
        let safeName = name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? name
        let data = try await send(makeRequest("services/\(id)/secrets/\(safeName)", method: "PUT",
                                              query: [URLQueryItem(name: "component", value: component)],
                                              body: Body(value: value)))
        return try decoder.decode(ServiceSecretMetadata.self, from: data)
    }

    public func deleteServiceSecret(_ id: String, component: String, name: String) async throws {
        struct DeletedReply: Decodable { let deleted: Bool }
        let safeName = name.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) ?? name
        let _: DeletedReply = try await delete("services/\(id)/secrets/\(safeName)",
                                               query: [URLQueryItem(name: "component", value: component)])
    }

    private struct EmptyObject: Encodable {}

    public func deleteSession(_ id: String) async throws { try await deleteRaw("sessions/\(id)") }
    /// Hard-delete a trashed session and all its data — irreversible (the Trash tab's "Delete
    /// Permanently"). Server: `DELETE /sessions/:id/purge`.
    public func purgeSession(_ id: String) async throws { try await deleteRaw("sessions/\(id)/purge") }
    /// Empty Trash: permanently delete every session one workspace's Trash lists. Answers how many went.
    public func emptySessionTrash(workspaceID: String) async throws -> Int {
        struct Purged: Decodable { let purged: Int }
        let answer: Purged = try await delete("sessions/trash", query: [URLQueryItem(name: "workspaceId", value: workspaceID)])
        return answer.purged
    }
    /// Pin/unpin: personal ordering that floats the session to the top of every list (POST to set,
    /// DELETE to clear). After either the caller refetches the list to pick up the new order.
    public func pinSession(_ id: String) async throws { _ = try await postRaw("sessions/\(id)/pin", body: Optional<Empty>.none) }
    public func unpinSession(_ id: String) async throws { try await deleteRaw("sessions/\(id)/pin") }
    /// Rename a session's display title (`PATCH /sessions/:id`). Pure metadata: the server allows it
    /// in any status — a dormant or completed session renames too — and never reloads the runner. It
    /// broadcasts `session.updated`, so the owner's other clients follow without a refetch.
    public func renameSession(_ id: String, title: String) async throws {
        let _: OkResponse = try await patch("sessions/\(id)", body: RenameSessionRequest(title: title))
    }

    // MARK: session tags (personal colored labels)

    /// The caller's tag library — the 7 seeded system tags plus any custom ones, picker-ordered
    /// (system first). An older server without the endpoint 404s; the caller treats that as "no tags".
    public func listSessionTags() async throws -> [SessionTag] { try await get("session-tags") }
    /// Create a custom tag (name + palette color); returns the created tag.
    public func createSessionTag(name: String, color: String) async throws -> SessionTag {
        try await post("session-tags", body: CreateSessionTagRequest(name: name, color: color))
    }
    /// Rename and/or recolor a custom tag (system tags are rejected server-side); returns the updated tag.
    public func updateSessionTag(_ id: String, name: String? = nil, color: String? = nil) async throws -> SessionTag {
        try await patch("session-tags/\(id)", body: UpdateSessionTagRequest(name: name, color: color))
    }
    /// Delete a custom tag; its links to sessions cascade away server-side.
    public func deleteSessionTag(_ id: String) async throws { try await deleteRaw("session-tags/\(id)") }
    /// Replace the full set of tags applied to a session; returns the session's new tag set.
    @discardableResult
    public func setSessionTags(_ sessionID: String, tagIDs: [String]) async throws -> [SessionTag] {
        try await put("sessions/\(sessionID)/tags", body: SetSessionTagsRequest(tagIds: tagIDs))
    }
    /// What this session's Retry button would re-send. Asked when the loaded event window holds no
    /// user message — a run's message sits thousands of events behind its tail — so the card offers
    /// the server's own choice rather than nothing at all. Web parity: `getSessionRetryMessage`.
    public func retryMessage(sessionID: String) async throws -> RetryMessage {
        try await get("sessions/\(sessionID)/retry-message")
    }

    /// Re-send that message now, the way the automatic retry does — the Retry's door when the words are
    /// another Orbit session's (`RetryMessage.sessionMessage`, `RetryRoute`): the server sends them as
    /// that session's, signed and with the request they were, instead of this client sending them again
    /// in the owner's name (docs/session-request-reply-contract.md §2.1). No key is sent: the server
    /// derives one from the failed message, so a second press — a double tap, a response lost and sent
    /// again — is the turn already queued (criterion 19). Web parity: `resendSessionRetryMessage`.
    public func resendRetryMessage(sessionID: String, provider: String? = nil,
                                   account: String? = nil, model: String? = nil,
                                   engine: String? = nil, switchEngine: Bool? = nil) async throws -> TurnAccepted {
        try await post("sessions/\(sessionID)/retry-message",
                       body: RetryResendRequest(provider: provider, account: account, model: model,
                                                engine: engine, switchEngine: switchEngine))
    }

    /// Turn off / put back the retry a spent quota or a transient provider error armed on this
    /// session. Arming is automatic when one of those kills a turn; the POST exists so the card's
    /// switch is a switch and not a one-way trapdoor, and carries the instant because the server
    /// dropped its copy when the retry was cancelled (the caller re-derives it — see
    /// `AutoRetryLogic.State.rearmAt`).
    public func cancelAutoRetry(sessionID: String) async throws {
        try await deleteRaw("sessions/\(sessionID)/auto-retry")
    }
    public func armAutoRetry(sessionID: String, at: Date) async throws {
        _ = try await postRaw("sessions/\(sessionID)/auto-retry",
                              body: ArmAutoRetryRequest(retryAt: Self.isoOut.string(from: at)))
    }
    private static let isoOut: ISO8601DateFormatter = {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime]
        return f
    }()

    // MARK: session folders (docs/session-folders-move-design.md §3)

    /// Every folder the caller has, in every workspace, by name. An older server without the
    /// endpoint 404s; the caller treats that as "no folders", which leaves the lists flat.
    public func listSessionFolders() async throws -> [SessionFolder] { try await get("session-folders") }
    /// Create a folder in one of the caller's workspaces; a name already used there is a 409.
    public func createSessionFolder(workspaceID: String, name: String) async throws -> SessionFolder {
        try await post("session-folders", body: CreateSessionFolderRequest(workspaceId: workspaceID, name: name))
    }
    /// Rename a folder; returns it as renamed. A name its workspace already has is a 409.
    public func renameSessionFolder(_ id: String, name: String) async throws -> SessionFolder {
        try await patch("session-folders/\(id)", body: RenameSessionFolderRequest(name: name))
    }
    /// Pin or unpin a folder at the top of its workspace's list; returns the updated folder.
    public func setSessionFolderPinned(_ id: String, pinned: Bool) async throws -> SessionFolder {
        try await patch("session-folders/\(id)", body: PinSessionFolderRequest(pinned: pinned))
    }
    /// Delete the folder and nothing else: the sessions in it go back to their workspace's list.
    public func deleteSessionFolder(_ id: String) async throws { try await deleteRaw("session-folders/\(id)") }
    /// File a session in one of its workspace's folders, or in none (`folderID` nil). Allowed for
    /// any session outside Trash, a running one included. The server broadcasts `session.updated`,
    /// whose summary carries the new `folderId`, so the owner's other clients follow.
    public func moveSession(_ id: String, folderID: String?) async throws {
        _ = try await postRaw("sessions/\(id)/move", body: MoveSessionRequest(folderId: folderID))
    }
    /// What the Move panel's Move to Another Workspace group lists, and what its confirmation says
    /// (docs/session-folders-move-design.md §5.4): each of the owner's other workspaces with whether
    /// the session can go there and why not, whether it has to be ended first, and the branch its
    /// changes stay on.
    public func sessionMoveTargets(_ id: String) async throws -> SessionMoveTargets {
        try await get("sessions/\(id)/move-targets")
    }
    /// Move an ended session to another workspace, filed in one of that workspace's folders or in
    /// none (`folderID` nil). A move the rules refuse as they stand now — the session woke up, the
    /// workspace was disabled — is a 409 whose message says why. The server broadcasts
    /// `session.updated`, whose summary names the new workspace.
    public func moveSession(_ id: String, toWorkspace workspaceID: String, folderID: String?) async throws {
        _ = try await postRaw("sessions/\(id)/move",
                              body: MoveSessionRequest(folderId: folderID, workspaceId: workspaceID))
    }

    /// Switch machines within the session's workspace, keeping its folder.
    public func moveSession(_ id: String, toMachine machineID: String) async throws {
        struct Request: Encodable { let machineId: String }
        _ = try await postRaw("sessions/\(id)/move", body: Request(machineId: machineID))
    }

    // MARK: public links — one per session, task or project (docs/share-links-design.md §5)

    /// The root's link that has not ended (nil when it has none), with how much each of its layers
    /// holds. Web parity: `getShareLink`.
    public func shareLink(_ kind: ShareRootKind, _ id: String) async throws -> ShareLinkRead {
        try await get("\(kind.pathSegment)/\(id)/share")
    }

    /// Open the root's link, or change the open one; answers the link as it now stands. Web parity:
    /// `putShareLink`.
    public func putShareLink(_ kind: ShareRootKind, _ id: String,
                             _ body: PutShareLinkRequest) async throws -> ShareLink {
        try await put("\(kind.pathSegment)/\(id)/share", body: body)
    }

    /// Access → Only you: its token stops opening at once, and opening the link again makes a new
    /// one. Nothing to turn off is not an error. Web parity: `turnOffShareLink`.
    public func turnOffShareLink(_ kind: ShareRootKind, _ id: String) async throws {
        try await deleteRaw("\(kind.pathSegment)/\(id)/share")
    }

    /// Every link this account has made — Active, Paused and Ended alike — for Settings → Shared
    /// links, of every kind this build draws: a server lists only the kinds a client names, so a
    /// build that predates a kind is never handed one it cannot decode. Web parity: `listShareLinks`.
    public func shareLinks() async throws -> [ShareLink] {
        let kinds = ShareLinkKind.allCases.map(\.rawValue).joined(separator: ",")
        let list: ShareLinkList = try await get("share-links", query: [URLQueryItem(name: "kind", value: kinds)])
        return list.links
    }

    /// Turn these links off in one go; answers how many were still on to turn off. Web parity:
    /// `turnOffShareLinks`.
    public func turnOffShareLinks(_ ids: [String]) async throws -> Int {
        let result: TurnOffShareLinksResult = try await post("share-links/turn-off",
                                                             body: TurnOffShareLinksRequest(shareLinkIds: ids))
        return result.count
    }

    // MARK: People who can reply — a session's guests (docs/session-guests-design.md §3, §7)

    /// The people the owner invited to reply in this session. Web parity: `getSessionGuests`.
    public func sessionGuests(_ sessionID: String) async throws -> [SessionGuestPerson] {
        let list: SessionGuestList = try await get("sessions/\(sessionID)/guests")
        return list.guests
    }

    /// The people the owner has invited before, to any session, for the email field: newest first,
    /// those already in this session left out. Web parity: `getSessionGuestSuggestions`.
    public func sessionGuestSuggestions(_ sessionID: String) async throws -> [SessionGuestSuggestion] {
        let list: SessionGuestSuggestionList = try await get("sessions/\(sessionID)/guests/suggestions")
        return list.people
    }

    /// Invite an Orbit account by the email it signs in with; answers the people as they now stand.
    /// Web parity: `inviteSessionGuest`.
    public func inviteSessionGuest(_ sessionID: String, email: String) async throws -> [SessionGuestPerson] {
        let list: SessionGuestList = try await post("sessions/\(sessionID)/guests",
                                                    body: InviteSessionGuestRequest(email: email))
        return list.guests
    }

    /// Take a guest out at once; answers the people who are left. Web parity: `removeSessionGuest`.
    public func removeSessionGuest(_ sessionID: String, userID: String) async throws -> [SessionGuestPerson] {
        let list: SessionGuestList = try await delete("sessions/\(sessionID)/guests/\(userID)")
        return list.guests
    }

    // MARK: The guest's door — Shared with me and the guest view (docs/session-guests-design.md §4, §7)

    /// Shared with me: every session the signed-in account was invited to reply in, newest invitation
    /// first. Web parity: `listGuestSessions`.
    public func guestSessions() async throws -> [GuestSessionSummary] {
        let list: GuestSessionList = try await get("guest-sessions")
        return list.sessions
    }

    /// Leave a session shared with you: it leaves Shared with me, its guest door answers 404 after,
    /// and your messages still queued are withdrawn. Web parity: `leaveGuestSession`.
    public func leaveGuestSession(_ sessionID: String) async throws {
        try await postRaw("guest-sessions/\(sessionID)/leave", body: Optional<Empty>.none)
    }

    /// The guest view's root: the head and the newest `limit` events. A 404 is "not shared with you"
    /// — removed, left, Trash and deleted all read the same. Web parity: `getGuestSession`.
    public func guestSession(_ sessionID: String, limit: Int) async throws -> GuestSession {
        try await get("guest-sessions/\(sessionID)", query: [
            URLQueryItem(name: "limit", value: String(limit)),
            URLQueryItem(name: "maxPayload", value: String(APIClient.maxEventPayload)),
        ])
    }

    /// The page of the guest's transcript just older than `before`. Web parity: `getGuestEventPage`.
    public func guestEventsBefore(_ sessionID: String, before: Int, limit: Int) async throws -> GuestEventPage {
        try await get("guest-sessions/\(sessionID)/events", query: [
            URLQueryItem(name: "before", value: String(before)),
            URLQueryItem(name: "limit", value: String(limit)),
            URLQueryItem(name: "maxPayload", value: String(APIClient.maxEventPayload)),
        ])
    }

    /// What the conversation added since `after`, and how it stands now: one read follows both.
    /// Web parity: `getGuestEventsAfter`.
    public func guestEventsAfter(_ sessionID: String, after: Int, limit: Int) async throws -> GuestSessionNow {
        try await get("guest-sessions/\(sessionID)/events", query: [
            URLQueryItem(name: "after", value: String(after)),
            URLQueryItem(name: "limit", value: String(limit)),
            URLQueryItem(name: "maxPayload", value: String(APIClient.maxEventPayload)),
        ])
    }

    /// One event whole, for a card that came back `truncated`. Web parity: `getGuestEventFull`.
    public func guestEventFull(_ sessionID: String, seq: Int) async throws -> RunEvent {
        try await get("guest-sessions/\(sessionID)/events/\(seq)")
    }

    /// The bytes of an image or file a turn of the shared session carried: the owner's
    /// `attachments/:id` answers a guest 404. Web parity: `fetchGuestAttachmentObjectUrl`.
    public func guestAttachment(_ sessionID: String, id: String) async throws -> Data {
        try await send(makeRequest("guest-sessions/\(sessionID)/attachments/\(id)", method: "GET",
                                   body: Optional<Empty>.none))
    }

    /// Guest attachment bytes along with `Content-Type` and `Content-Disposition` filename headers.
    public func guestAttachmentWithMetadata(_ sessionID: String, id: String) async throws -> FetchedAttachment {
        let (data, response) = try await sendResponse(
            makeRequest("guest-sessions/\(sessionID)/attachments/\(id)", method: "GET", body: Optional<Empty>.none)
        )
        return FetchedAttachment(data: data, response: response)
    }

    /// Upload one image for a guest's next message (`POST /guest-sessions/:id/attachments`): PNG,
    /// JPEG, WebP or GIF, at most 5 MB. Answers the attachment id `sendGuestTurn` carries; a 404 is
    /// "no longer shared".
    @discardableResult
    public func uploadGuestAttachment(_ sessionID: String, filename: String, mimeType: String,
                                      data: Data) async throws -> String {
        let boundary = "orbit.\(UUID().uuidString)"
        var req = try makeRequest("guest-sessions/\(sessionID)/attachments", method: "POST",
                                  body: Optional<Empty>.none)
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        req.httpBody = Multipart.body(boundary: boundary, fieldName: "file",
                                      filename: filename, mimeType: mimeType, fileData: data)
        let respData = try await send(req)
        return try decoder.decode(AttachmentRef.self, from: respData).id
    }

    /// A guest's message — text, images uploaded through `uploadGuestAttachment`, or both — a turn of
    /// the owner's session, which restarts it when it has ended. No images omits `attachmentIds`.
    /// Web parity: `sendGuestTurn`.
    /// `nextTurn` queues it behind a running turn (`intent: NEXT_TURN`, the guest's Queue); left out,
    /// the server puts it into the running turn when it can. `skipTranslation` / `optimizedTranslation`
    /// carry an unedited ✦ result (D2), as on the owner's send.
    @discardableResult
    public func sendGuestTurn(_ sessionID: String, clientTurnId: String, content: String,
                              attachmentIds: [String] = [], nextTurn: Bool = false,
                              skipTranslation: Bool = false,
                              optimizedTranslation: String? = nil) async throws -> GuestTurnAccepted {
        try await post("guest-sessions/\(sessionID)/turns",
                       body: GuestTurnRequest(clientTurnId: clientTurnId, content: content,
                                              attachmentIds: attachmentIds.isEmpty ? nil : attachmentIds,
                                              intent: nextTurn ? "NEXT_TURN" : nil,
                                              skipTranslation: skipTranslation ? true : nil,
                                              optimizedTranslation: optimizedTranslation))
    }

    /// Send one of the guest's own queued messages into the turn running now. With no turn left to
    /// join it is refused 409 `CURRENT_WORK_UNAVAILABLE` (with its `reason`) and stays queued; a 404
    /// is "no longer shared". Web parity: `steerGuestTurn`.
    @discardableResult
    public func steerGuestTurn(_ sessionID: String, turnId: String) async throws -> GuestTurnAccepted {
        try await postEmpty("guest-sessions/\(sessionID)/turns/\(turnId)/steer")
    }

    /// A guest's ✦ Optimize: the draft improved from the shared transcript's turns only. Refused 404
    /// (no live invitation), 409 `PROMPT_OPTIMIZER_OFF`, 400, 429 `PROMPT_OPTIMIZER_DAILY_LIMIT` and 422.
    /// Web parity: `optimizeGuestPrompt`.
    public func optimizeGuestPrompt(_ sessionID: String, draft: String) async throws -> PromptOptimization {
        try await post("guest-sessions/\(sessionID)/prompt-optimizations",
                       body: GuestPromptOptimizationRequest(draft: draft))
    }

    /// Withdraw one of the guest's own messages still waiting in the queue (only before the runner
    /// picks it up). Web parity: `cancelGuestTurn`.
    public func cancelGuestTurn(_ sessionID: String, turnId: String) async throws {
        _ = try await send(makeRequest("guest-sessions/\(sessionID)/turns/\(turnId)", method: "DELETE",
                                       body: Optional<Empty>.none))
    }

    /// The caller's own messages not delivered yet — queued, or held for their translation — oldest
    /// first. Web parity: `getGuestTurns`.
    public func guestTurns(_ sessionID: String) async throws -> [GuestQueuedTurn] {
        try await get("guest-sessions/\(sessionID)/turns")
    }

    /// Translate one of the guest's own held messages again (FAILED or lost TRANSLATING → TRANSLATING),
    /// as the owner's Retry does. Web parity: `retryGuestTurnTranslation`.
    public func retryGuestTurnTranslation(_ sessionID: String, turnId: String) async throws -> TranslationActionResponse {
        try await postEmpty("guest-sessions/\(sessionID)/turns/\(turnId)/translation/retry")
    }

    /// Deliver one of the guest's own held messages as they wrote it, untranslated (SENT_AS_WRITTEN),
    /// as the owner's Send as written does. Web parity: `sendGuestTurnAsWritten`.
    public func sendGuestTurnAsWritten(_ sessionID: String, turnId: String) async throws -> TranslationActionResponse {
        try await postEmpty("guest-sessions/\(sessionID)/turns/\(turnId)/translation/send-as-written")
    }

    // MARK: personal access tokens — listed and revoked here, issued only on the web
    // (docs/personal-access-token-design.md §6.5, §9)

    /// Every token this account has issued, newest first — Active, Revoked and Expired alike — for
    /// Settings → Access tokens. Never the token itself: the server keeps only its hash. Web parity:
    /// `listAccessTokens`.
    public func accessTokens() async throws -> [AccessToken] {
        let list: AccessTokenList = try await get("access-tokens")
        return list.tokens
    }

    /// Revoke one of this account's tokens at once; anything using it gets a 401 from then on.
    /// Idempotent. Web parity: `revokeAccessToken`.
    @discardableResult
    public func revokeAccessToken(_ id: String) async throws -> RevokedAccessToken {
        try await delete("access-tokens/\(id)")
    }

    // MARK: accounts — the person's own and the teams they are in

    private static let teamScope = URLQueryItem(name: "scope", value: WorkScope.team.rawValue)

    /// A request about the person rather than the account they are in: it carries no `X-Orbit-Account`, so it is answered
    /// even after they have left that account.
    private func aboutPerson<B: Encodable>(_ path: String, method: String, body: B?) throws -> URLRequest {
        var req = try makeRequest(path, method: method, body: body)
        req.setValue(nil, forHTTPHeaderField: Self.accountHeader)
        return req
    }

    public func accounts() async throws -> [AccountSummary] {
        try decoder.decode([AccountSummary].self,
                           from: await send(aboutPerson("accounts", method: "GET", body: Optional<Empty>.none)))
    }

    /// `key` is one press's own: sent again after a lost answer it brings back the same team.
    public func createTeam(name: String, key: String) async throws -> AccountSummary {
        try decoder.decode(AccountSummary.self,
                           from: await send(aboutPerson("accounts", method: "POST", body: ["name": name, "key": key])))
    }

    public func acceptTeamInvite(token: String) async throws -> AccountSummary {
        try decoder.decode(AccountSummary.self,
                           from: await send(aboutPerson("accounts/invites/accept", method: "POST", body: ["token": token])))
    }

    /// What an invitation's link is for. Answered signed out too.
    public func viewTeamInvite(token: String) async throws -> TeamInvitation {
        try decoder.decode(TeamInvitation.self,
                           from: await send(aboutPerson("accounts/invites/view", method: "POST", body: ["token": token])))
    }

    /// The invitations sent to the reader's own address.
    public func myTeamInvites() async throws -> [TeamInvitation] {
        try decoder.decode([TeamInvitation].self,
                           from: await send(aboutPerson("accounts/invites", method: "GET", body: Optional<Empty>.none)))
    }

    public func acceptMyTeamInvite(_ id: String) async throws -> AccountSummary {
        try decoder.decode(AccountSummary.self,
                           from: await send(aboutPerson("accounts/invites/\(id)/accept", method: "POST", body: Optional<Empty>.none)))
    }

    /// What a team's own link is for. Answered signed out too.
    public func viewTeamLink(token: String) async throws -> TeamLinkView {
        try decoder.decode(TeamLinkView.self,
                           from: await send(aboutPerson("accounts/join/view", method: "POST", body: ["token": token])))
    }

    public func teamJoinStanding(token: String) async throws -> TeamJoinStanding {
        try decoder.decode(TeamJoinStanding.self,
                           from: await send(aboutPerson("accounts/join/mine", method: "POST", body: ["token": token])))
    }

    public func askToJoinTeam(token: String) async throws -> TeamJoinStanding {
        try decoder.decode(TeamJoinStanding.self,
                           from: await send(aboutPerson("accounts/join", method: "POST", body: ["token": token])))
    }

    public func withdrawTeamJoin(_ id: String) async throws {
        _ = try await send(aboutPerson("accounts/join/\(id)", method: "DELETE", body: Optional<Empty>.none))
    }

    private struct TeamLinkAnswer: Decodable { let link: String? }

    /// The link of the team this client is in, or nil while there is none.
    public func teamLink() async throws -> String? {
        let answer: TeamLinkAnswer = try await get("account/join-link")
        return answer.link
    }

    /// The team's link, made if there is none. `replace` makes another, and the one people have stops working.
    public func makeTeamLink(replace: Bool = false) async throws -> String? {
        let answer: TeamLinkAnswer = try await post("account/join-link", body: replace ? ["replace": true] : [:])
        return answer.link
    }

    public func endTeamLink() async throws { try await deleteRaw("account/join-link") }

    /// Who asks to join. An Owner's or Admin's to read and answer.
    public func teamJoinRequests() async throws -> [TeamJoinRequest] { try await get("account/join-requests") }

    /// Lets somebody in with `role`; with none, declines.
    public func answerTeamJoin(_ id: String, role: AccountRole?) async throws {
        if let role {
            _ = try await postRaw("account/join-requests/\(id)/approve", body: ["role": role.rawValue])
        } else {
            _ = try await postRaw("account/join-requests/\(id)/decline", body: Optional<Empty>.none)
        }
    }

    public func accountMembers() async throws -> AccountMembers { try await get("account/members") }

    public func renameTeam(_ name: String) async throws { _ = try await patchRaw("account", body: ["name": name]) }

    public func inviteMember(email: String, role: AccountRole) async throws -> AccountInviteSent {
        try await post("account/invites", body: ["email": email, "role": role.rawValue])
    }

    public func revokeInvite(_ id: String) async throws { try await deleteRaw("account/invites/\(id)") }

    public func setMemberRole(_ userID: String, _ role: AccountRole) async throws {
        _ = try await patchRaw("account/members/\(userID)", body: ["role": role.rawValue])
    }

    public func removeMember(_ userID: String) async throws { try await deleteRaw("account/members/\(userID)") }

    public func leaveTeam() async throws { _ = try await postRaw("account/leave", body: Optional<Empty>.none) }

    private struct VisibilityAnswer: Decodable { let visibility: WorkVisibility }

    public func visibilityDefault() async throws -> WorkVisibility {
        let answer: VisibilityAnswer = try await get("account/visibility-default")
        return answer.visibility
    }

    /// The caller's own choice; the server takes nobody else's.
    public func setVisibilityDefault(_ visibility: WorkVisibility, userID: String) async throws {
        _ = try await patchRaw("account/members/\(userID)/visibility-default", body: ["visibility": visibility.rawValue])
    }

    public func setWorkVisibility(_ kind: WorkKind, id: String, _ visibility: WorkVisibility) async throws {
        _ = try await patchRaw("account/work/\(kind.rawValue)/\(id)/visibility", body: ["visibility": visibility.rawValue])
    }

    public func putInCharge(_ kind: WorkKind, id: String, userID: String) async throws {
        _ = try await patchRaw("account/work/\(kind.rawValue)/\(id)/responsible", body: ["userId": userID])
    }

    public func pushAsMe() async throws -> PushAsMe { try await get("account/push-as-me") }

    public func answerPushAsMe(_ answer: PushAsMeAnswer) async throws -> PushAsMe {
        try await put("account/push-as-me", body: ["answer": answer.rawValue])
    }

    /// The approvals that wait on this person in the account, wherever each was asked.
    public func approvalsWaitingOnYou() async throws -> [WaitingApproval] { try await get("account/approvals") }

    /// Decides one of them by its own id, which needs no sight of its conversation.
    public func decideWaitingApproval(_ id: String, _ req: ApprovalDecisionRequest) async throws {
        _ = try await postRaw("account/approvals/\(id)/decision", body: req)
    }

    /// The requests to take work out of the team. An Owner's or Admin's to read and answer.
    public func moveRequests() async throws -> [MoveRequest] { try await get("account/move-requests") }

    public func decideMoveRequest(_ id: String, approve: Bool) async throws {
        _ = try await postRaw("account/move-requests/\(id)/\(approve ? "approve" : "decline")", body: Optional<Empty>.none)
    }

    // MARK: approvals

    public func approvals(sessionID: String, status: String = "PENDING") async throws -> [ApprovalInfo] {
        try await get("sessions/\(sessionID)/approvals", query: [URLQueryItem(name: "status", value: status)])
    }

    /// Every AskUserQuestion card of the session, decided or not: an answered question's record
    /// shows the questions as its card did, in the owner's language (web: `listQuestionApprovals`).
    public func questionApprovals(sessionID: String) async throws -> [ApprovalInfo] {
        try await get("sessions/\(sessionID)/approvals", query: [URLQueryItem(name: "toolName", value: "AskUserQuestion")])
    }

    /// Prompt optimizer: DeepSeek improves a composer draft (docs/prompt-optimizer-design.md). One call
    /// per press; 409 PROMPT_OPTIMIZER_OFF, 404, 400 and 422 PROMPT_OPTIMIZATION_FAILED throw.
    public func optimizePrompt(_ req: PromptOptimizationRequest) async throws -> PromptOptimization {
        try await post("prompt-optimizations", body: req)
    }

    /// Settings › Translation: translate a held message again (FAILED → TRANSLATING).
    public func retryTurnTranslation(sessionID: String, turnId: String) async throws -> TranslationActionResponse {
        try await postEmpty("sessions/\(sessionID)/turns/\(turnId)/translation/retry")
    }

    /// Settings › Translation: deliver a held message untranslated (SENT_AS_WRITTEN).
    public func sendTurnAsWritten(sessionID: String, turnId: String) async throws -> TranslationActionResponse {
        try await postEmpty("sessions/\(sessionID)/turns/\(turnId)/translation/send-as-written")
    }

    /// Settings › Translation: translate a reply (or suggestion) whose translation failed again; the
    /// result comes as a live `translation` event.
    public func retryReplyTranslation(sessionID: String, seq: Int) async throws {
        _ = try await postRaw("sessions/\(sessionID)/events/\(seq)/translation/retry", body: Optional<Empty>.none)
    }

    public func decideApproval(sessionID: String, approvalID: String, _ req: ApprovalDecisionRequest) async throws {
        _ = try await postRaw("sessions/\(sessionID)/approvals/\(approvalID)/decision", body: req)
    }

    /// The completion decisions THIS session is being asked to make — the read the web decision
    /// rail is built from, and the one both clients draw their evidence cards from (see
    /// `EvidenceDecision.swift`).
    ///
    /// The session is required rather than optional because every row carries whether THAT session
    /// may answer it: a queue that did not know who was reading it could only report a question,
    /// never whether the reader is allowed to settle it.
    public func pendingEvidenceDecisions(decidingSessionID: String) async throws -> EvidenceDecisionQueue {
        try await get("tasks/evidence-decisions/pending",
                      query: [URLQueryItem(name: "decidingSessionId", value: decidingSessionID)])
    }

    /// The evidence decision door, with this device's own credential — no agent between the press
    /// and the door. The body names the session the answer is given from, and the door holds it to
    /// the same independence check and revision compare-and-set a runner's answer meets.
    public func decideEvidence(taskID: String,
                               _ req: EvidenceDecisionRequest) async throws -> EvidenceDecisionResult {
        try await post("tasks/\(taskID)/evidence/decision", body: req)
    }

    /// Restart the task from the owner's pending row that offers it (`EvidenceRestart`). A Run press:
    /// `triggerId` is drawn at the gesture (`PublicID.newToken`) and names it.
    public func restartTaskFromEvidence(taskID: String, evidenceRevision: String,
                                        triggerId: String) async throws -> EvidenceRestartResult {
        try await post(EvidenceRestart.path(taskID: taskID, evidenceRevision: evidenceRevision),
                       body: EvidenceRestartRequest(triggerId: triggerId))
    }

    /// What one version of a task's evidence cites, a page at a time, for the card that shows it
    /// (`EvidenceFiles.swift`): read from rows, so a file reads the same after it has expired. The
    /// first page leaves the offset out, as web's read does.
    public func evidenceFiles(taskID: String, revision: String, offset: Int = 0) async throws -> EvidenceFilePage {
        try await get("tasks/\(taskID)/evidence/\(revision)/files",
                      query: offset > 0 ? [URLQueryItem(name: "offset", value: String(offset))] : [])
    }

    /// Pin a file or take its pin away. A pin brings back a file with a tombstone whose bytes remain, and
    /// once they have gone it answers 410.
    public func setAttachmentPinned(_ id: String, pinned: Bool) async throws -> EvidenceFilePinAnswer {
        let data = try await send(makeRequest("attachments/\(id)/pin", method: pinned ? "PUT" : "DELETE",
                                              body: Optional<Empty>.none))
        return try decoder.decode(EvidenceFilePinAnswer.self, from: data)
    }

    // MARK: an OWNER_CONFIRMED task — the question only its owner answers

    /// What an OWNER_CONFIRMED task is waiting on and what its owner has decided about it — the read
    /// the confirmation card is drawn from (`OwnerConfirmation.swift`), in the session whose run
    /// reported. Owner-authenticated like the door it feeds: nothing here is a description of a
    /// question, it is the question.
    public func ownerConfirmation(taskID: String) async throws -> OwnerConfirmationView {
        try await get("tasks/\(taskID)/owner-confirmation")
    }

    /// The owner-confirmation door, with this device's own credential.
    ///
    /// Deliberately the app's own route and nothing else: `makeRequest` sets no
    /// `x-orbit-session-id`, and that is half of the rule — the door refuses every request that
    /// names a session, which is how each agent tool and CLI call reaches Orbit. An
    /// OWNER_CONFIRMED task is confirmed or sent back by the account owner in the app and by
    /// nobody else, so a client that added that header would be refused and should be.
    public func decideOwnerConfirmation(taskID: String,
                                        _ req: OwnerDecisionRequest) async throws -> OwnerDecisionResult {
        try await post("tasks/\(taskID)/owner-confirmation", body: req)
    }

    /// The server's own `code` for a refusal, when the error carries one.
    ///
    /// Every door of this service answers a refusal as `{ code, kind, requiredAction, message }`, and
    /// a client that has to say WHICH refusal it met — "this card is out of date" rather than a bare
    /// "not recorded" — needs the code rather than the prose. Nil for anything that is not a refusal
    /// with a code: a transport error, an HTML error page, a body from something that is not Orbit.
    public static func refusalCode(_ error: Error) -> String? {
        refusalString(error, "code")
    }

    /// One of a refusal's own fields, when the error carries it as a string — `code`, or what a door
    /// names beside it, such as the account a duplicate sign-in turned out to be (`email`).
    public static func refusalString(_ error: Error, _ field: String) -> String? {
        guard case APIError.http(_, let body) = error, let body,
              let data = body.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return nil }
        return object[field] as? String
    }

    /// Why a request didn't go through, as the tail of one English sentence — the prose half of
    /// what `refusalCode` answers in codes, and what every line that reports a failed press is
    /// built from.
    ///
    /// Never the error itself. Interpolated, an `APIError` prints
    /// `http(status: 503, body: Optional(""))` and a dropped connection prints the whole
    /// `Error Domain=NSURLErrorDomain Code=-1005 "…" UserInfo={_kCFStreamErrorCodeKey=53, …}`
    /// dump: it reads as a crash log and says nothing about what happened or what to do next.
    public static func failureReason(_ error: Error) -> String {
        if let apiError = error as? APIError {
            switch apiError {
            case .http(let status, let body):
                return ComposerLogic.serverMessage(body) ?? "the server returned \(status)"
            case .unauthorized:    return "you're signed out"
            case .invalidResponse: return "the server's reply couldn't be read"
            case .notConfigured:   return "no server is configured"
            }
        }
        if error is URLError {
            // Not `localizedDescription` — it follows the device language, and these are the app's
            // English strings.
            return "the connection dropped"
        }
        return error.localizedDescription
    }

    // MARK: a project's ruler — the two standing questions its owner answers

    /// The loosening proposals this project's owner is being asked to decide, each carrying the
    /// one-time `commitToken` that answers it.
    ///
    /// Owner-authenticated and nothing else: what comes back is not a description of a proposal but
    /// the ability to answer one, so the rule that governs the decision door governs this read too.
    /// A client re-reads it to decide whether its own buttons are still live rather than trusting
    /// the frame a card was rendered from — see `CriteriaDecision.swift`.
    public func pendingCriteriaDecisions(projectID: String) async throws -> PendingCriteriaDecisionQueue {
        try await get("projects/\(projectID)/acceptance/criteria-decisions/pending")
    }

    /// The decision door. Two keys: the proposal's `commitToken`, which says WHAT is being decided,
    /// and this request's own credential, which says who decided — no agent between the press and
    /// the door.
    public func decideCriteriaChange(projectID: String, intentID: String,
                                     _ req: CriteriaDecisionRequest) async throws -> CriteriaDecisionResult {
        try await post("projects/\(projectID)/acceptance/criteria-decisions/\(intentID)", body: req)
    }

    /// Whether the account owner has confirmed that the standard set as it stands expresses what
    /// this project is for, and — when they confirmed an earlier wording — that it no longer does.
    public func acceptanceConfirmation(projectID: String) async throws -> StandardSetConfirmationStanding {
        try await get("projects/\(projectID)/acceptance/confirmation")
    }

    /// Confirm the set. The digest is required by the door and is the whole point of it: without
    /// naming a version, "confirm the criteria" would mean "confirm whatever they say when this
    /// request lands", and an edit arriving between the render and the press would be signed unread.
    public func confirmAcceptanceCriteria(projectID: String,
                                          criteriaDigest: String) async throws -> StandardSetConfirmationStanding {
        try await post("projects/\(projectID)/acceptance/confirmation",
                       body: ConfirmAcceptanceCriteriaRequest(criteriaDigest: criteriaDigest))
    }

    /// The criteria themselves, for the card that asks somebody to confirm them: a confirmation of
    /// a set the reader cannot read is the "signed unread" this whole path exists to prevent.
    /// Decoded through a narrow view of the project document — this client has no project screen.
    public func projectCriteria(projectID: String) async throws -> ProjectCriteriaDocument {
        try await get("projects/\(projectID)")
    }

    /// Start the project: the criteria confirmed by the seal the owner read, and the settings on the
    /// card, in one write (`StartProject.body`). The owner's own credential and no acting session —
    /// the door refuses one. A seal that moved, or a project already started, is a 409 and nothing
    /// is written. The answer is not read here: what the start left is drawn from the reads that
    /// follow it (the receipt, the project), as the browser does.
    public func startProject(projectID: String, _ body: StartProjectRequestBody) async throws {
        try await postRaw("projects/\(projectID)/start", body: body)
    }

    /// Record the project done (`POST /projects/:id/done`): the request the press answers, the seal
    /// the owner read and the gaps accepted, in one write (`ProjectDone.body`). The owner's own
    /// credential and no acting session — the door refuses one. A request that was superseded, or a
    /// seal that moved, is a 409 and nothing is written.
    public func projectDoneCheck(projectID: String) async throws -> ProjectDoneCheck {
        try await get("projects/\(projectID)/done-check")
    }

    public func recordProjectDone(projectID: String,
                                  _ body: ProjectDoneRequestBody) async throws -> ProjectDoneRecord {
        try await post("projects/\(projectID)/done", body: body)
    }

    /// "Not yet…" on the coordinator's request to record the project done: the request is ended and
    /// the owner's note goes to the coordinator conversation with the card's facts.
    public func declineDoneRequest(projectID: String, itemID: String,
                                   note: String, sendAsWritten: Bool = false) async throws -> ProjectDoneRequestDeclined {
        try await post("projects/\(projectID)/done-requests/\(itemID)/decline",
                       body: ProjectDoneDeclineBody(note: note, sendAsWritten: sendAsWritten))
    }

    /// Unified owner "Not yet…" door: routes to the item endpoint for a named `DONE_REQUEST` and
    /// `POST /projects/:id/done/decline` when `requestID` is nil (`RECORD_AS_DONE`).
    public func declineProjectDone(projectID: String, requestID: String?,
                                   note: String = "", sendAsWritten: Bool = false) async throws -> ProjectDoneRequestDeclined {
        if let requestID {
            return try await declineDoneRequest(projectID: projectID, itemID: requestID,
                                                note: note, sendAsWritten: sendAsWritten)
        }
        return try await post("projects/\(projectID)/done/decline",
                              body: ProjectDoneUnifiedDeclineBody(requestId: nil, note: note, sendAsWritten: sendAsWritten))
    }

    // MARK: the done card's follow-ups (`ProjectDoneFollowUps.swift`)

    /// Move to a follow-up… (`POST /projects/:id/criteria/:criterionKey/move`): one unmet criterion
    /// and its open serving tasks, to an open project or a new one. The owner's alone.
    public func moveCriterion(projectID: String, criterionKey: String,
                              _ body: MoveCriterionBody) async throws -> MoveCriterionResult {
        try await post("projects/\(projectID)/criteria/\(criterionKey)/move", body: body)
    }

    /// The owner's Confirm sheet on a criterion met by confirmation.
    public func confirmCriterion(projectID: String, criterionID: String,
                                 _ body: ConfirmCriterionBody) async throws {
        try await postRaw("projects/\(projectID)/criteria/\(criterionID)/confirmations", body: body)
    }

    /// Withdraw a standing confirmation: the criterion goes back to waiting for one.
    public func withdrawCriterionConfirmation(projectID: String, criterionID: String) async throws {
        try await postRaw("projects/\(projectID)/criteria/\(criterionID)/confirmations/withdraw",
                          body: Optional<Empty>.none)
    }

    /// Run an Agent check of a criterion against its verification method.
    public func startCriterionCheck(projectID: String, criterionID: String) async throws {
        try await postRaw("projects/\(projectID)/criteria/\(criterionID)/checks",
                          body: Empty())
    }

    /// "Met by: …" — the set restated with one criterion's mode changed. A change of mode is a
    /// criteria change, so the server may hold it for a decision; the answer then says so.
    public func setCriteriaModes(_ projectID: String, _ body: CriteriaModeBody) async throws -> CriteriaModeAnswer {
        try await patch("projects/\(projectID)", body: body)
    }

    // MARK: owner requests — what a session asked the account owner to do

    /// `state` is `open`, `done`, `declined` or `all`; newest first.
    public func ownerRequests(state: String) async throws -> OwnerRequestList {
        try await get("owner-requests", query: [URLQueryItem(name: "state", value: state)])
    }

    public func ownerRequest(_ id: String) async throws -> OwnerRequest {
        try await get("owner-requests/\(id)")
    }

    /// The owner did what was asked; a decision says which option, or in what words.
    public func completeOwnerRequest(_ id: String, _ body: OwnerRequestDoneBody) async throws -> OwnerRequest {
        try await post("owner-requests/\(id)/done", body: body)
    }

    /// A condition's 30-day question answered by its option (0 Keep waiting, 1 Stop). The answer is a kind
    /// `OwnerRequest` does not read, so it is taken as it comes and the list is read again.
    @discardableResult
    public func answerConditionItem(_ id: String, option: Int) async throws -> JSONValue {
        try await post("owner-requests/\(id)/done", body: OwnerRequestDoneBody(option: option))
    }

    public func declineOwnerRequest(_ id: String, reason: String, sendAsWritten: Bool = false) async throws -> OwnerRequest {
        try await post("owner-requests/\(id)/decline",
                       body: OwnerRequestDeclineBody(reason: reason, sendAsWritten: sendAsWritten))
    }

    /// A WIKI_CREATE card's Create wiki (docs/wiki-explicit-creation-design.md §3.6): the owner's door that makes the
    /// wiki with maintenance on and its plan's first draft asked for, and settles the card DONE.
    public func createWikiFromOwnerRequest(_ id: String) async throws -> OwnerRequest {
        try await postEmpty("owner-requests/\(id)/create-wiki")
    }

    /// A CHANGE card's Apply: writes the runner's Max Concurrent and settles the card DONE.
    public func applyOwnerRequestChange(_ id: String, _ body: OwnerRequestApplyBody) async throws -> OwnerRequest {
        try await post("owner-requests/\(id)/apply", body: body)
    }

    /// A GIT_IDENTITY card's Save and continue: the server saves the name and email to the repository's .git/config on its
    /// runner, resumes the paused writes and settles the card DONE. 400 for a blank or multi-line value, nothing sent.
    public func answerOwnerRequestGitIdentity(_ id: String, _ body: OwnerRequestGitIdentityBody) async throws -> OwnerRequest {
        var request = try makeRequest("owner-requests/\(id)/git-identity", method: "POST", body: body)
        // The server waits up to a minute for the runner to save it before answering, so this waits longer than that.
        request.timeoutInterval = 75
        return try decoder.decode(OwnerRequest.self, from: try await send(request))
    }

    /// A SETTINGS_CHANGE card's Save changes (design §5.2): writes the proposed values and settles the card DONE. A value
    /// that moved since is refused 409 SETTINGS_STALE and nothing is written.
    public func applyOwnerRequestSettings(_ id: String) async throws -> OwnerRequest {
        try await postEmpty("owner-requests/\(id)/apply-settings")
    }

    /// A PROJECT_REOPEN card's Reopen (docs/project-reopen-request-design.md §4.2): reopens the project as the project
    /// page's press does and settles every pending reopen request of it DONE. Answers with the card.
    public func reopenProjectFromOwnerRequest(_ id: String) async throws -> OwnerRequest {
        try await postEmpty("owner-requests/\(id)/reopen-project")
    }

    /// A LANDING_POLICY_CHANGE card's Apply (docs/design/agent-first-landing.md §9.3, §10.3): applies the proposed
    /// landing policy edit, bumps policyRevision, and settles the card DONE.
    public func applyOwnerRequestLandingPolicy(_ id: String) async throws -> OwnerRequest {
        try await postEmpty("owner-requests/\(id)/apply-landing-policy")
    }

    /// A PUBLIC_PREVIEW card's Make public: the only door that grants public access, for the time written on the card.
    /// Settles the card DONE; the ordinary done door refuses this kind.
    public func confirmOwnerRequestPublicPreview(_ id: String) async throws -> OwnerRequest {
        try await postEmpty("owner-requests/\(id)/confirm-public-preview")
    }

    /// Undo of a settings change (design §5.3): the owner's own preferences PATCH with each key's `from`.
    public func undoSettingsChange(_ values: [String: JSONValue]) async throws -> User {
        try await patch("users/me/preferences", body: values)
    }

    /// A SECRET request's key, in the body and nowhere else; the answer never carries it back.
    public func submitOwnerSecret(_ id: String, _ body: OwnerRequestSecretBody) async throws -> OwnerRequest {
        try await post("owner-requests/\(id)/secret", body: body)
    }

    /// Take back a key that has not reached the runner yet.
    public func cancelOwnerSecret(_ id: String) async throws -> OwnerRequest {
        try await postEmpty("owner-requests/\(id)/secret/cancel")
    }

    /// Revoke a delivered key: the runner removes it on its next heartbeat.
    public func revokeOwnerSecret(_ id: String) async throws -> OwnerRequest {
        try await postEmpty("owner-requests/\(id)/secret/revoke")
    }

    /// The owner's saved secrets, by label: no route returns a value.
    public func accountSecrets() async throws -> AccountSecretList {
        try await get("account-secrets")
    }

    // Settings → Secrets (the web's lib/accountSecrets.ts): the saved secrets with their dates and live copies, every
    // copy on a machine, and the page's four writes. No answer carries a value.

    /// The saved secrets as the Secrets page lists them: `GET /account-secrets`, read in full.
    public func savedAccountSecrets() async throws -> [SavedAccountSecret] {
        let list: SavedAccountSecretList = try await get("account-secrets")
        return list.secrets
    }

    /// Every copy on a machine: live, and removed in the last 30 days (`removed=30d`, as the web asks).
    public func secretGrants() async throws -> [SecretGrant] {
        let list: SecretGrantList = try await get("account-secrets/grants",
                                                  query: [URLQueryItem(name: "removed", value: "30d")])
        return list.grants
    }

    /// Revoke one copy, as its card's Revoke would: a delivered one is removed, one not delivered yet is cancelled.
    public func revokeSecretGrant(_ id: String) async throws {
        try await postRaw("account-secrets/grants/\(id)/revoke", body: Optional<Empty>.none)
    }

    /// Add a saved secret. The answer is its label and dates, never the value.
    public func createSavedSecret(label: String, value: String) async throws -> SavedAccountSecret {
        try await post("account-secrets", body: CreateAccountSecretBody(label: label, value: value))
    }

    /// Replace a saved secret's value. Answered with no content.
    public func replaceSavedSecret(_ id: String, value: String) async throws {
        _ = try await send(makeRequest("account-secrets/\(id)", method: "PUT", body: ReplaceAccountSecretBody(value: value)))
    }

    /// Delete a saved secret; `revokeCopies` also revokes every live copy made from it.
    public func deleteSavedSecret(_ id: String, revokeCopies: Bool) async throws {
        let query = revokeCopies ? [URLQueryItem(name: "revokeCopies", value: "true")] : []
        _ = try await send(makeRequest("account-secrets/\(id)", method: "DELETE", query: query, body: Optional<Empty>.none))
    }

    // MARK: a project's owner items — the merge to confirm, and the coordinator's question

    /// What this project still owes somebody a decision about, split by who is expected to act
    /// (contract §4.8). The cards read the `needsYou` half; the other half is what the coordinator
    /// is working through, which this client shows nobody.
    public func projectOpenItems(projectID: String) async throws -> ProjectOpenItemsView {
        try await get("projects/\(projectID)/open-items")
    }

    /// Answer the coordinator's question (§5.2 R10). The owner's own credential and no acting
    /// session: the door refuses one, because a question put to the owner is the owner's to answer.
    public func answerOpenItem(projectID: String, itemID: String,
                               _ req: OwnerAnswerRequest) async throws -> OwnerAnswerReceipt {
        try await post("projects/\(projectID)/open-items/\(itemID)/answer", body: req)
    }

    /// Mark a silent landing as handled by hand, with the reason that ending needs (§4.7, mock 7 方案 B).
    ///
    /// The owner's own credential and no acting session, like the answer door beside it. The reason is
    /// required by the door and is the whole of what the record gains: nothing on the line could
    /// verify the ending for itself — work that landed by hand leaves no receipt behind — so the row
    /// keeps who closed it and why.
    public func resolveOpenItem(projectID: String, itemID: String,
                                _ req: OpenItemResolveRequest) async throws -> OpenItemResolved {
        try await post("projects/\(projectID)/open-items/\(itemID)/resolve", body: req)
    }

    /// Accept work that reached main without the owner's confirmation (§10.8): it stays where it
    /// landed, and the item ends ACCEPTED. The owner's own credential, like the doors above; the
    /// door takes no body, and its answer is not drawn — the read that follows is.
    public func acceptOpenItem(projectID: String, itemID: String) async throws {
        try await postRaw("projects/\(projectID)/open-items/\(itemID)/accept", body: Optional<Empty>.none)
    }

    /// Observe again (§10.8, O-T5): queue an observation of the project's line — or join the one
    /// already queued — with the reason the door requires. Nothing closes at the press: the item
    /// stays open, being handled, until the observation sees the work.
    public func observeIntegration(projectID: String, _ req: IntegrationObserveRequest) async throws {
        try await postRaw("projects/\(projectID)/integration/observe", body: req)
    }

    /// Lift the pause on the coordinator (§6.3 F-T4, mock 6 ①) — the owner's alone. Resuming
    /// without raising anything is what the plain press means, so no limits travel with it.
    public func resumeProjectFuse(projectID: String, episodeID: String) async throws -> FuseResumed {
        try await postEmpty("projects/\(projectID)/fuse/\(episodeID)/resume")
    }

    /// Run a failed task landing again (`POST /projects/:id/tasks/:taskId/integration/retry`) — the
    /// owner's own door (§4.7, T5). The reason is required: it is the record the rerun leaves, and
    /// it is what the coordinator is told when the item is being handled.
    ///
    /// The owner's own credential and no acting session, like the three doors above: the door
    /// refuses a session, and it is the same decision the coordinator's card-gated route makes.
    public func retryTaskIntegration(projectID: String, taskID: String,
                                     _ req: IntegrationRetryRequest) async throws -> IntegrationRetryReceipt {
        try await post("projects/\(projectID)/tasks/\(taskID)/integration/retry", body: req)
    }

    /// Run a blocked candidate's failed check again
    /// (`POST /projects/:id/promotions/:promotionId/integration/retry`) — the owner's own door
    /// (§4.7, T5). No new candidate is created: the check is queued again on this one, and the
    /// reason travels with it.
    public func retryPromotionCheck(projectID: String, promotionID: String,
                                    _ req: IntegrationRetryRequest) async throws -> IntegrationRetryReceipt {
        try await post("projects/\(projectID)/promotions/\(promotionID)/integration/retry", body: req)
    }

    /// What this project is currently asking its owner to merge, or nil when it is asking nothing.
    /// The door answers a bare `null` for that, which decodes straight into the optional.
    public func currentPromotion(projectID: String) async throws -> ProjectPromotionView? {
        let current: ProjectPromotionView? = try await get("projects/\(projectID)/promotions/current")
        return current
    }

    /// The merges this project has already made, newest first (§3.6) — what the conversation draws
    /// each record from, at the moment it happened.
    ///
    /// ITS OWN DOOR, not `currentPromotion` above: that one is the candidate on offer, and it moves
    /// on to the next candidate the branch produces, so a receipt drawn from it describes a
    /// different merge every time that happens. A MERGED row is terminal, immutable, and carries its
    /// own `mergedSha`/`mergedAt`.
    public func mergedPromotions(projectID: String) async throws -> [ProjectPromotionView] {
        try await get("projects/\(projectID)/promotions/merged")
    }

    /// M-T4: merge it. The candidate's source SHA travels with the press, so a card rendered before
    /// a newer candidate superseded it is refused rather than merging something else.
    public func confirmPromotion(projectID: String, promotionID: String,
                                 sourceSha: String?) async throws -> ProjectPromotionView {
        try await post("projects/\(projectID)/promotions/\(promotionID)/confirm",
                       body: ConfirmPromotionRequest(sourceSha: sourceSha))
    }

    /// M-T5: not now. The branch stays exactly where it is and the next landing offers it again.
    public func declinePromotion(projectID: String,
                                 promotionID: String) async throws -> ProjectPromotionView {
        try await postEmpty("projects/\(projectID)/promotions/\(promotionID)/decline")
    }

    /// M-T10: call back a confirmed merge, while its job has not reached the push.
    public func cancelPromotion(projectID: String,
                                promotionID: String) async throws -> ProjectPromotionView {
        try await postEmpty("projects/\(projectID)/promotions/\(promotionID)/cancel")
    }

    // MARK: a landing session's own doors (§2.9 LS6)

    /// Stop a task's in-flight landing (J-T8): a queued one ends at once, a running claim is asked
    /// and answers at its next report, and one past the push boundary is refused. The page then
    /// re-reads the landing; the door's answer is not drawn.
    public func stopTaskIntegration(projectID: String, taskID: String) async throws {
        let _: JSONValue = try await postEmpty(
            "projects/\(projectID)/tasks/\(taskID)/integration/stop")
    }

    /// Abandon a running job whose runner stopped reporting (J-T10) — the X-E5 card's lead door and
    /// the landing page's timed-out one.
    public func abandonIntegrationJob(projectID: String, jobID: String) async throws {
        let _: JSONValue = try await postEmpty(
            "projects/\(projectID)/integration/jobs/\(jobID)/abandon")
    }

    /// Re-run a timed-out merge check on the same candidate (Re-run the check, revision 16): no new
    /// candidate. The owner route takes a reason (`RetryIntegrationDto.reason`, at least one
    /// character), and each door names where it was pressed — the merge card sends
    /// `LandingPageCopy.rerunCheckReason`, the landing page `rerunLandingCheckReason`, as web and
    /// Android do.
    public func rerunPromotionCheck(projectID: String, promotionID: String, reason: String) async throws {
        _ = try await postRaw(
            "projects/\(projectID)/promotions/\(promotionID)/integration/retry",
            body: ["reason": reason])
    }

    /// One page of a landing's check output (§2.2 J-T4, §2.9 LS2). Read only when a log is opened.
    public func landingLog(sessionID: String, _ selectors: LandingLogSelectors,
                           cursor: String? = nil) async throws -> LandingLogPage {
        var query = [URLQueryItem(name: "jobId", value: selectors.jobId)]
        if let claim = selectors.claim { query.append(URLQueryItem(name: "claim", value: String(claim))) }
        if let round = selectors.round { query.append(URLQueryItem(name: "round", value: String(round))) }
        if let check = selectors.check { query.append(URLQueryItem(name: "check", value: String(check))) }
        if let cursor, !cursor.isEmpty { query.append(URLQueryItem(name: "cursor", value: cursor)) }
        return try await get("sessions/\(sessionID)/landing/log", query: query)
    }

    // MARK: a project's crossings — work asked across its line, answered by its owner

    /// What has been asked about work crossing into or out of this project, in either direction:
    /// filings, dependencies and moves, whether answered or not (`ProjectCrossings`).
    public func projectCrossings(projectID: String) async throws -> [ProjectCrossing] {
        try await get("projects/\(projectID)/handoffs")
    }

    /// Answer one crossing, from this project's page. The crossing key travels with the answer, so
    /// one given on a list that changed since it was read is refused rather than recorded against
    /// another crossing. A yes to a move IS the move: the server moves the task and spends the
    /// request in the same write, or refuses with nothing written. The owner's own credential —
    /// the door refuses a personal access token. The answer is not read here: the list the press
    /// re-reads says what it left, as the browser does.
    public func decideProjectCrossing(projectID: String, crossing: ProjectCrossing,
                                      _ decision: ProjectCrossingDecision) async throws {
        try await postRaw("projects/\(projectID)/handoffs/\(ProjectCrossings.doorID(crossing))/decision",
                          body: ProjectCrossings.request(crossing, decision))
    }

    /// The task moves this conversation draws, as batches (`GET /sessions/:id/task-moves`): those
    /// it asked for and those into a project it coordinates — every waiting batch, then the latest
    /// answered ones. A session with none answers `[]`.
    public func sessionTaskMoves(sessionID: String) async throws -> [TaskMoveBatch] {
        try await get("sessions/\(sessionID)/task-moves")
    }

    /// Answer a whole batch of task moves with one press. Every move travels with the crossing key
    /// the card read, and if any one names another crossing or is no longer waiting the server
    /// writes nothing and refuses the batch (`APPROVAL_TARGET_MISMATCH` /
    /// `HANDOFF_ALREADY_ANSWERED`). Answers the batch's rows as they stand now.
    public func decideTaskMoveBatch(sessionID: String, moves: [ProjectCrossing],
                                    _ decision: ProjectCrossingDecision) async throws -> [ProjectCrossing] {
        let data = try await postRaw("sessions/\(sessionID)/task-moves/decision",
                                     body: TaskMoves.answer(moves, decision))
        return try decoder.decode([ProjectCrossing].self, from: data)
    }

    // MARK: projects — the index and one project's page

    /// `GET /projects`: every project this account owns, newest first; `status` narrows the read.
    public func projects(status: ProjectStatus? = nil, scope: WorkScope = .mine) async throws -> [ProjectSummary] {
        var q = status.map { [URLQueryItem(name: "status", value: $0.rawValue)] } ?? []
        if scope == .team { q.append(Self.teamScope) }
        return try await get("projects", query: q)
    }

    /// `GET /projects/sidebar`: open projects with the session list's activity and task progress.
    public func sidebarProjects() async throws -> [ProjectSummary] {
        try await get("projects/sidebar")
    }

    /// `GET /projects/:id`: the project's own record — goal, criteria and what the read says about
    /// their work, the integration settings, the Automatic switch.
    public func project(_ projectID: String) async throws -> ProjectDocument {
        try await get("projects/\(projectID)")
    }

    /// Where the project's work stands, lane by lane, and how many dependencies it has.
    public func projectPanorama(_ projectID: String) async throws -> ProjectPanorama {
        try await get("projects/\(projectID)/panorama")
    }

    /// The integration line and what its queue is doing.
    public func projectIntegration(_ projectID: String) async throws -> ProjectIntegrationView {
        try await get("projects/\(projectID)/integration")
    }

    /// The owner's Retry on a job the integration view says can be retried (`retryable`): the
    /// silent generation ends and the next one is queued. Answers the integration view read again.
    public func retryIntegrationJob(_ projectID: String, jobID: String) async throws -> ProjectIntegrationView {
        try await postEmpty("projects/\(projectID)/integration/jobs/\(jobID)/retry")
    }

    /// The owner's "Land without the check" on a landing in flight (§2.4 J-S5): the server stops it
    /// and lands it again with the landing check not run, recorded as skipped by the owner. The
    /// answer is not read: the card redraws from the integration view read again.
    public func skipLandingCheck(_ projectID: String, taskID: String) async throws {
        try await postRaw("projects/\(projectID)/tasks/\(taskID)/integration/skip-merge-check",
                          body: ["reason": ProjectPage.landingSkipCheckReason])
    }

    /// One page of the project's top-level tasks, newest first.
    public func projectTaskPage(_ projectID: String, cursor: String? = nil,
                                limit: Int = 100) async throws -> ProjectTaskPage {
        var q = [URLQueryItem(name: "limit", value: String(limit))]
        if let cursor { q.append(URLQueryItem(name: "cursor", value: cursor)) }
        return try await get("projects/\(projectID)/tasks/page", query: q)
    }

    /// What the project's coordination is, and what opening it would do right now — a read, so the
    /// card knows before any press whether the press would refuse.
    public func projectCoordinatorStatus(_ projectID: String) async throws -> ProjectCoordinatorStatus {
        try await get("projects/\(projectID)/coordinator/status")
    }

    /// Resolve-or-create the project's one coordinator conversation. Idempotent: a second press
    /// answers with the same conversation and `created: false`.
    public func openProjectCoordinator(_ projectID: String) async throws -> ProjectCoordinatorOpened {
        try await postEmpty("projects/\(projectID)/coordinator")
    }

    /// Record the project done or cancelled, or reopen it.
    public func updateProjectStatus(_ projectID: String,
                                    to status: ProjectStatus) async throws -> ProjectDocument {
        try await patch("projects/\(projectID)", body: UpdateProjectStatusRequest(status: status))
    }

    /// How it runs' half of the authorization set — Automatic and the concurrency limit — fenced on
    /// the revision the page read: a write racing another edit of the set is refused 409
    /// `STALE_CONFIG_REVISION` rather than applied over it.
    public func updateProjectAuthorization(_ projectID: String,
                                           _ body: UpdateProjectAuthorizationRequest) async throws -> ProjectDocument {
        try await patch("projects/\(projectID)", body: body)
    }

    /// The line, the merge check and the escalation window (§1.2 L5). A line that started
    /// integrating is 409 `INTEGRATION_LINE_LOCKED`; the other two change for the life of the
    /// project.
    public func updateProjectIntegration(_ projectID: String,
                                         _ body: UpdateProjectIntegrationRequest) async throws -> ProjectIntegrationView {
        try await patch("projects/\(projectID)/integration", body: body)
    }

    // MARK: Agent-First Landing policy & candidates (§10.3)

    /// Read this project's sealed landing policy (or legacy v1 compat view).
    public func projectLandingPolicy(_ projectID: String) async throws -> ProjectLandingPolicy {
        try await get("projects/\(projectID)/landing-policy")
    }

    /// Owner-interactive update to a project's landing policy (`PATCH /projects/:id/landing-policy`).
    public func updateProjectLandingPolicy(_ projectID: String,
                                           _ body: UpdateProjectLandingPolicyBody) async throws -> ProjectLandingPolicy {
        try await patch("projects/\(projectID)/landing-policy", body: body)
    }

    /// Observe landing candidates for a project (`GET /projects/:id/landings`), including read-derived `quiet`/`quietSeconds`.
    public func projectLandingCandidates(_ projectID: String,
                                         candidateId: String? = nil,
                                         state: String? = nil) async throws -> ProjectLandingsResponse {
        var query: [URLQueryItem] = []
        if let candidateId, !candidateId.isEmpty {
            query.append(URLQueryItem(name: "candidateId", value: candidateId))
        }
        if let state, !state.isEmpty {
            query.append(URLQueryItem(name: "state", value: state))
        }
        return try await get("projects/\(projectID)/landings", query: query)
    }

    /// Owner interactive approval of an `AWAITING_OWNER` landing candidate with strict `{ candidateTreeSha, policyRevision }` CAS.
    public func approveLandingCandidate(projectID: String,
                                        candidateID: String,
                                        _ body: ApproveLandingCandidateBody) async throws -> ApproveLandingCandidateResponse {
        try await post("projects/\(projectID)/landings/\(candidateID)/approve", body: body)
    }

    /// Owner interactive decline of an `AWAITING_OWNER` landing candidate, with what it means for the work.
    public func declineLandingCandidate(projectID: String,
                                        candidateID: String,
                                        reason: String? = nil,
                                        reasonKind: LandingDeclineReasonKind? = nil) async throws -> DeclineLandingCandidateResponse {
        try await post("projects/\(projectID)/landings/\(candidateID)/decline",
                       body: DeclineOrCancelLandingCandidateBody(reason: reason, reasonKind: reasonKind))
    }

    /// E2's "It's safe · let agents continue" (design §3.4): clears a prompt-injection flag on a candidate whose checks did
    /// not all finish and hands the work back to agents. Owner-only; answers the candidate as it now stands.
    public func clearInjectionLandingCandidate(projectID: String, candidateID: String) async throws -> ProjectLandingCandidate {
        try await postEmpty("projects/\(projectID)/landings/\(candidateID)/clear-injection")
    }

    /// Owner interactive cancel of a non-terminal landing candidate before the synchronous `PUSH` boundary.
    public func cancelLandingCandidate(projectID: String,
                                       candidateID: String,
                                       reason: String? = nil) async throws -> CancelLandingCandidateResponse {
        try await post("projects/\(projectID)/landings/\(candidateID)/cancel",
                       body: DeclineOrCancelLandingCandidateBody(reason: reason))
    }

    /// The owner's Revert on one of the coordinator's recorded landing-check changes (§12.15 P-R1):
    /// its old value is put back as the owner's own, so the coordinator needs a card for that field
    /// from then on. Answers the revert's own record; the page reads the project again.
    public func revertSettingChange(_ projectID: String, changeID: String) async throws -> ProjectSettingChange {
        try await postEmpty("projects/\(projectID)/setting-changes/\(changeID)/revert")
    }

    /// Pause project: nothing starts its tasks or merges it into main by itself until it is resumed;
    /// runs already going finish. The owner's own credential and no acting session — the door
    /// refuses one.
    public func pauseProject(_ projectID: String) async throws -> ProjectPauseState {
        try await postEmpty("projects/\(projectID)/pause")
    }

    /// Resume project: the pause lifted.
    public func resumeProject(_ projectID: String) async throws -> ProjectPauseState {
        try await postEmpty("projects/\(projectID)/resume")
    }

    /// Remove an EMPTY project; one that still holds tasks is a 409 naming how many.
    public func deleteProject(_ projectID: String) async throws {
        try await deleteRaw("projects/\(projectID)")
    }

    /// The whole project's dependency picture, folded by the server, not a page of it.
    public func projectDependencyGraph(_ projectID: String) async throws -> ProjectDependencyGraph {
        try await get("projects/\(projectID)/dependency-graph")
    }

    /// The run queue: what can start now or is running, the tasks that release the most work first.
    public func projectReadyToRun(_ projectID: String, limit: Int = 5) async throws -> ProjectReadyToRun {
        try await get("projects/\(projectID)/panorama/ready",
                      query: [URLQueryItem(name: "limit", value: String(limit))])
    }

    /// End one project blocker, with the reason the server records beside who gave it.
    public func resolveProjectBlocker(projectID: String, blockerID: String, reason: String) async throws {
        try await postRaw("projects/\(projectID)/blockers/\(blockerID)/resolve",
                          body: ResolveProjectBlockerRequest(reason: reason))
    }

    /// Replace the project's coordinator conversation with an empty one. On a conversation that is
    /// still open the server completes it first — the caller asks before pressing this. A workspace
    /// named opens the new one there, and the project is coordinated from it afterwards; none keeps
    /// the one the project is coordinated in, with no body, as before.
    /// The New Session draft's Send also names what the new one runs on (`successor`) and the owner's first
    /// instruction (`message`), queued after the coordinator's opening.
    public func replaceProjectCoordinator(_ projectID: String,
                                          workspaceID: String? = nil,
                                          successor: ReplaceCoordinatorSuccessor? = nil,
                                          message: String? = nil) async throws -> ProjectCoordinatorOpened {
        guard workspaceID != nil || successor != nil || message != nil else {
            return try await postEmpty("projects/\(projectID)/coordinator/replace")
        }
        return try await post("projects/\(projectID)/coordinator/replace",
                              body: ReplaceProjectCoordinatorRequest(workspaceId: workspaceID, successor: successor,
                                                                     message: message))
    }

    /// The waits the project's coordinator would hand over — the confirm's "N pending waits move
    /// over" row (docs/coordinator-handoff.md). Empty hides the row.
    public func coordinatorPendingWaits(_ projectID: String) async throws -> [CoordinatorPendingWait] {
        try await get("projects/\(projectID)/coordinator/pending-waits")
    }

    /// One of the handoff's presses: `start` is Hand over, then `skip` (Skip the note / Hand over without
    /// a note), `cancel` (Cancel handover / Keep this coordinator) and `retry` (Try again). Each
    /// answers the handoff as it now stands; a 409 is a press that does not fit its state.
    public func coordinatorHandoff(_ projectID: String,
                                   _ action: CoordinatorHandoffAction = .start,
                                   successor: CoordinatorHandoffSuccessor? = nil) async throws -> CoordinatorHandoffView {
        let path = "projects/\(projectID)/coordinator/handoff\(action.pathSuffix)"
        if action == .cancel { return try await postEmpty(path) }
        return try await post(path, body: CoordinatorHandoffRequest(successor: successor))
    }

    // MARK: agents / runners

    public func agents() async throws -> [Agent] { try await get("agents") }
    public func agent(_ id: String) async throws -> Agent { try await get("agents/\(id)") }
    public func createAgent(_ req: CreateAgentRequest) async throws -> Agent { try await post("agents", body: req) }
    public func updateAgent(_ id: String, _ req: UpdateAgentRequest) async throws -> Agent { try await patch("agents/\(id)", body: req) }
    public func deleteAgent(_ id: String) async throws { try await deleteRaw("agents/\(id)") }
    /// What a workspace's sessions no longer ask about: the "always allow" answers that outlived the session they
    /// were given in (GET /agents/:id/permission-rules).
    public func workspacePermissionRules(_ id: String) async throws -> [WorkspacePermissionRule] {
        try await get("agents/\(id)/permission-rules")
    }
    /// Revoke one standing grant: the workspace's sessions ask about that call again.
    public func removeWorkspacePermissionRule(_ id: String, ruleID: String) async throws {
        try await deleteRaw("agents/\(id)/permission-rules/\(ruleID)")
    }
    public func reorderAgents(_ ids: [String]) async throws { try await postRaw("agents/reorder", body: ReorderAgentsRequest(ids: ids)) }

    public func previewMachine(in workspaceID: String, parameters: [String: String]) async throws -> WorkspaceMachinePreview {
        do {
            return try await post("workspaces/\(workspaceID)/resolve-machine", body: parameters)
        } catch APIError.http(let status, let body) where status == 400 || status == 409 {
            if let body, let refusal = try? decoder.decode(WorkspaceMachinePreview.self, from: Data(body.utf8)),
               refusal.message != nil { return refusal }
            throw APIError.http(status: status, body: body)
        }
    }

    public func changeMachine(in workspaceID: String, _ change: WorkspaceMachineChange) async throws {
        let path = "workspaces/\(workspaceID)/machines"
        switch change {
        case let .attach(runnerID, workDir):
            var body = ["runnerId": runnerID]
            body["workDir"] = workDir
            try await postRaw(path, body: body)
        case let .detach(machineID):
            try await deleteRaw("\(path)/\(machineID)")
        case let .reorder(machineIDs):
            try await postRaw("\(path)/reorder", body: ["machineIds": machineIDs])
        case let .scheduling(machineID, automatic):
            _ = try await send(makeRequest("\(path)/\(machineID)", method: "PATCH",
                                           body: ["schedulingMode": automatic ? "AUTO" : "MANUAL"]))
        case let .retryClone(machineID):
            try await postRaw("\(path)/\(machineID)/clone/retry", body: Optional<Empty>.none)
        }
    }


    // MARK: tasks
    public func tasks() async throws -> [TaskItem] { try await get("tasks") }
    /// `creatorSessionId` scopes the page to the tasks one session created — where that session's
    /// "Tasks created here" card sends View all. A scope, so it narrows the counts
    /// (`taskCounts`) too.
    /// `projectId` is a project's tasks, or `"none"` for the tasks filed under no project — the
    /// Tasks page's scope. `labels` narrows to the tasks carrying all of them, counts included; sent
    /// repeated so a label may contain a comma.
    public func taskPage(cursor: String? = nil, limit: Int = 200, status: String? = nil,
                         query: String? = nil,
                         counts: TaskPageCountsMode = .full,
                         creatorSessionId: String? = nil,
                         projectId: String? = nil,
                         labels: [String] = [], scope: WorkScope = .mine) async throws -> TaskPage {
        var q = [URLQueryItem(name: "limit", value: String(limit))]
        if let cursor { q.append(URLQueryItem(name: "cursor", value: cursor)) }
        if let status { q.append(URLQueryItem(name: "status", value: status)) }
        if let creatorSessionId { q.append(URLQueryItem(name: "creatorSessionId", value: creatorSessionId)) }
        if let projectId { q.append(URLQueryItem(name: "projectId", value: projectId)) }
        for label in labels { q.append(URLQueryItem(name: "labels", value: label)) }
        if let query, !query.isEmpty { q.append(URLQueryItem(name: "q", value: query)) }
        if counts != .full { q.append(URLQueryItem(name: "counts", value: counts.rawValue)) }
        if scope == .team { q.append(Self.teamScope) }
        return try await getCancellable("tasks/page", query: q)
    }
    /// Scope-wide tab/progress totals are independent from page filter/search. Keeping them on
    /// their own cancellable request lets rapid query changes reuse one in-flight scope read.
    public func taskCounts(creatorSessionId: String? = nil,
                           projectId: String? = nil, labels: [String] = []) async throws -> TaskPageCounts {
        var q: [URLQueryItem] = []
        if let creatorSessionId { q.append(URLQueryItem(name: "creatorSessionId", value: creatorSessionId)) }
        if let projectId { q.append(URLQueryItem(name: "projectId", value: projectId)) }
        for label in labels { q.append(URLQueryItem(name: "labels", value: label)) }
        return try await getCancellable("tasks/counts", query: q)
    }
    /// Happening now: running, queued, in progress and failed, in scope — bounded, with its total.
    public func activeTasks(projectId: String? = nil,
                            scope: WorkScope = .mine) async throws -> ActiveTasksPage {
        var q: [URLQueryItem] = []
        if let projectId { q.append(URLQueryItem(name: "projectId", value: projectId)) }
        if scope == .team { q.append(Self.teamScope) }
        return try await getCancellable("tasks/active", query: q)
    }
    /// Every label in scope with its tallies.
    public func taskLabels(projectId: String? = nil,
                           scope: WorkScope = .mine) async throws -> TaskLabelSummary {
        var q: [URLQueryItem] = []
        if let projectId { q.append(URLQueryItem(name: "projectId", value: projectId)) }
        if scope == .team { q.append(Self.teamScope) }
        return try await getCancellable("tasks/labels", query: q)
    }
    public func task(_ id: String) async throws -> TaskItem { try await get("tasks/\(id)") }
    /// One list-row-shaped task for a `task.changed` event. Unlike `task(_:)`, this deliberately
    /// omits comments/session history and returns only the row plus its live/dependency overlays.
    public func taskRow(_ id: String) async throws -> TaskItem { try await get("tasks/\(id)/row") }
    public func createTask(_ req: CreateTaskRequest) async throws -> TaskItem { try await post("tasks", body: req) }
    public func updateTask(_ id: String, _ req: UpdateTaskRequest) async throws -> TaskItem { try await patch("tasks/\(id)", body: req) }
    public func deleteTask(_ id: String) async throws { try await deleteRaw("tasks/\(id)") }
    /// Re-run the check on a FAILED EXECUTABLE task (docs/task-run-sidebar-design.md, D3 = A): its acceptance
    /// command runs once more in its latest run, and no agent turn starts. No body: the server names the press,
    /// so a double press queues one round.
    public func rerunTaskCheck(_ id: String) async throws {
        try await postRaw("tasks/\(id)/rerun-check", body: Optional<Empty>.none)
    }
    /// Run one owned task now, under the name of the press that asked for it — see `RunTaskRequest`.
    ///
    /// `triggerId` is REQUIRED rather than optional. The server still accepts the bodiless POST
    /// every deployed build sends, and always will, but a client that can name its request and
    /// quietly does not has given up the idempotency the field exists for without saying so. Draw
    /// it at the gesture (`PublicID.newToken`) and hand it down; never here, where the 401
    /// refresh-and-retry would be a second name for one press.
    public func executeTask(_ id: String, triggerId: String) async throws {
        // Encoded ONCE, outside the loop: every attempt is byte-identical by construction rather
        // than because two encodings happened to agree.
        let request = try makeRequest("tasks/\(id)/execute", method: "POST",
                                      body: RunTaskRequest(triggerId: triggerId))
        var lastError: Error?
        for attempt in 0..<Self.runRequestResendAttempts {
            if attempt > 0 {
                // Throws `CancellationError` if the caller went away, which is how cancellation is
                // respected: a withdrawn press is not resent.
                try await Task.sleep(nanoseconds: Self.runRequestResendBaseDelayNanos << (attempt - 1))
            }
            do {
                _ = try await send(request)
                return
            } catch let error as APIError where Self.isRunRequestInProgress(error) {
                lastError = error // the answer exists but is not ready; ask again under this name
            } catch let error as APIError {
                // The server ANSWERED — 400, 403, 409 `TASK_RUN_REQUEST_MISMATCH` — or the session
                // is gone. An answer is the result, not a fault to paper over.
                throw error
            } catch let error as URLError where error.code == .cancelled {
                throw error // withdrawn, not lost
            } catch {
                lastError = error // no answer ever arrived; this press may already be running
            }
        }
        // The real last answer, not a summary of it: a press that ran out of attempts while the
        // control plane kept saying "being answered right now" has to be told that.
        throw lastError ?? APIError.invalidResponse
    }
    /// The iPhone's Select Tasks › Run. The press is named in the request (`triggerId`), drawn at
    /// the gesture exactly as `executeTask`'s is, so the 401 refresh-and-retry resends one press.
    public func batchExecute(_ req: BatchExecuteRequest) async throws { try await postRaw("tasks/batch-execute", body: req) }
    public func batchStop(_ req: BatchStopRequest) async throws { try await postRaw("tasks/batch-stop", body: req) }
    public func batchAssign(_ req: BatchAssignRequest) async throws { try await postRaw("tasks/batch-assign", body: req) }
    public func batchDelete(_ req: BatchDeleteRequest) async throws { try await postRaw("tasks/batch-delete", body: req) }
    public func addTaskComment(taskID: String, _ req: CreateTaskCommentRequest) async throws { try await postRaw("tasks/\(taskID)/comments", body: req) }
    public func removeTaskComment(taskID: String, commentID: String) async throws { try await deleteRaw("tasks/\(taskID)/comments/\(commentID)") }
    public func addTaskDependency(taskID: String, _ req: AddDependencyRequest) async throws { try await postRaw("tasks/\(taskID)/dependencies", body: req) }
    public func removeTaskDependency(taskID: String, dependsOnTaskID: String) async throws { try await deleteRaw("tasks/\(taskID)/dependencies/\(dependsOnTaskID)") }
    /// `GET /tasks/:id/attribution`: where this work counts, where it was noticed, which crossing
    /// touches it and what blocks it — the detail page's Attribution block.
    public func taskAttribution(_ id: String) async throws -> TaskAttribution { try await get("tasks/\(id)/attribution") }
    /// `GET /tasks/:id/evidence`: every version of the task's completion evidence, oldest first,
    /// each with its decision once it has one.
    public func taskEvidence(_ id: String) async throws -> [TaskEvidenceRevision] { try await get("tasks/\(id)/evidence") }
    /// `GET /tasks/:id/dependency-graph`, asked the way the browser's panel asks it: both directions,
    /// up to 500 tasks, unary chains paired.
    public func taskDependencyGraph(_ id: String) async throws -> TaskDependencyGraph {
        try await get("tasks/\(id)/dependency-graph", query: [
            URLQueryItem(name: "direction", value: "both"),
            URLQueryItem(name: "maxNodes", value: "500"),
            URLQueryItem(name: "pairUnary", value: "true"),
        ])
    }

    // MARK: watches (docs/watch-contract.md)

    /// `GET /watches`: the newest 100, narrowed to one state when `state` is given.
    public func watches(state: WatchState? = nil) async throws -> [Watch] {
        try await get("watches", query: state.map { [URLQueryItem(name: "state", value: $0.rawValue)] } ?? [])
    }
    /// `GET /watches?needsAttention=true`: the newest 100 watches that need attention (contract `attention`) — an
    /// end nobody was told about, or a delivery that failed — whatever state each is in.
    public func watchesNeedingAttention() async throws -> [Watch] {
        try await get("watches", query: [URLQueryItem(name: "needsAttention", value: "true")])
    }
    /// Everything a task's Followed by, the Watching card and the session rows draw from, as one list. Each read
    /// answers with at most 100 watches, so the live states and the ones that need attention are read on their own
    /// beside the newest of every state: neither a live watch nor a failure waiting to be seen is pushed out by
    /// however many watches ended after it. `WatchIndex.merge` keeps each watch once, newest first.
    public func followedWatches() async throws -> [Watch] {
        let active = try await watches(state: .active)
        let paused = try await watches(state: .paused)
        let recent = try await watches()
        let attention = try await watchesNeedingAttention()
        return WatchIndex.merge([active, paused, recent, attention])
    }
    /// Follow: create a watch; answers with it as it stands (already MATCHED when the condition held).
    public func createWatch(_ req: CreateWatchRequest) async throws -> Watch { try await post("watches", body: req) }

    // MARK: wiki (docs/wiki-contract.md) — the user door, `/api/wiki`

    /// `GET /wiki/spaces`: every space, by slug, each with the proposals waiting in it (`pendingOps`)
    /// — what the drawer's amber number sums.
    public func wikiSpaces() async throws -> [WikiSpace] { try await get("wiki/spaces") }
    /// `GET /wiki/spaces/:id?include=usage`: one space, with the rolling window its usage band reads.
    public func wikiSpace(_ id: String) async throws -> WikiSpace {
        try await get("wiki/spaces/\(id)", query: [URLQueryItem(name: "include", value: "usage")])
    }
    /// `GET /wiki/spaces/:id/entries`: a space's entries of every status, newest recorded first — of one
    /// kind when `kind` is given. The server answers 200 at most.
    public func wikiEntries(spaceID: String, kind: WikiEntryKind? = nil, limit: Int = 200) async throws -> [WikiEntry] {
        var query = [URLQueryItem(name: "limit", value: String(limit))]
        if let kind { query.insert(URLQueryItem(name: "kind", value: kind.rawValue), at: 0) }
        return try await get("wiki/spaces/\(spaceID)/entries", query: query)
    }
    /// `GET /wiki/spaces/:id/timeline`: what changed, newest first.
    public func wikiTimeline(spaceID: String) async throws -> WikiTimeline {
        try await get("wiki/spaces/\(spaceID)/timeline")
    }
    /// `GET /wiki/spaces/:id/health`: every active entry of the space, and where its maintenance run
    /// stands — what the home's status line says (contract `maintenance.health`).
    public func wikiHealth(spaceID: String) async throws -> WikiSpaceHealth {
        try await get("wiki/spaces/\(spaceID)/health")
    }
    /// `GET /wiki/spaces/:id/jobs`: the space's newest server runs with their calls — what Activity's Runs band
    /// and a run's page draw (contract `jobs.read`, P9).
    public func wikiJobs(spaceID: String) async throws -> WikiJobsRead {
        try await get("wiki/spaces/\(spaceID)/jobs")
    }
    /// `GET /wiki/system-model`: the deployment's System model — its name and state, never its address or key —
    /// and whether the server executes this account's wiki (contract `systemModel.read`).
    public func wikiSystemModel() async throws -> WikiSystemModelStatus {
        try await get("wiki/system-model")
    }
    /// `GET /wiki/spaces/:id/articles`: the category directory — categories → topics → each topic's
    /// article and its subtopic parts (contract `articles.reads.directory`).
    public func wikiArticleDirectory(spaceID: String) async throws -> WikiArticleDirectory {
        try await get("wiki/spaces/\(spaceID)/articles")
    }
    /// `GET /wiki/spaces/:id/articles/:slug[/:part]`: one of a topic's articles, its footnotes resolved
    /// to the entries they name. A 404 is a topic with no such article yet.
    public func wikiArticle(spaceID: String, slug: String, part: Int) async throws -> WikiArticle {
        try await get(part > 0 ? "wiki/spaces/\(spaceID)/articles/\(slug)/\(part)" : "wiki/spaces/\(spaceID)/articles/\(slug)")
    }
    /// `GET /wiki/spaces/:id/article-index`: every article of the space, A to Z.
    public func wikiArticleIndex(spaceID: String) async throws -> WikiArticleIndex {
        try await get("wiki/spaces/\(spaceID)/article-index")
    }
    /// `GET /wiki/spaces/:id/topics/:slug`: the entries that file themselves under a topic.
    public func wikiTopic(spaceID: String, slug: String) async throws -> WikiTopicView {
        try await get("wiki/spaces/\(spaceID)/topics/\(slug)")
    }
    /// `GET /wiki/review`: the changesets with an op still waiting for the owner, across every space,
    /// or one space's when `spaceID` is given. Pages through with `cursor` so large queues never truncate
    /// behind `pendingOps`. Their decided ops ride along; Review keeps the pending.
    public func wikiReview(spaceID: String? = nil, pageSize: Int = 100) async throws -> [WikiChangeset] {
        var items: [WikiChangeset] = []
        var seen = Set<String>()
        var cursor: String?
        repeat {
            var query: [URLQueryItem] = []
            if let spaceID { query.append(URLQueryItem(name: "space", value: spaceID)) }
            if pageSize != 100 { query.append(URLQueryItem(name: "limit", value: String(pageSize))) }
            if let cursor { query.append(URLQueryItem(name: "cursor", value: cursor)) }
            let page: [WikiChangeset] = try await get("wiki/review", query: query)
            var added = 0
            for row in page where seen.insert(row.id).inserted {
                items.append(row)
                added += 1
            }
            if page.count < pageSize || added == 0 { break }
            cursor = page.last?.id
        } while cursor != nil
        return items
    }
    /// `GET /wiki/changesets/:id`: one run as its page reads it — its ops, the entries they name, what it
    /// did counted, and whether Revert run… would take anything back — whatever of it waits in Review.
    public func wikiChangeset(_ id: String) async throws -> WikiChangesetView {
        try await get("wiki/changesets/\(id)")
    }
    /// `GET /wiki/entries/:id?include=sources,history,exposure`: one entry and what its page draws.
    public func wikiEntry(_ id: String) async throws -> WikiEntryDetail {
        try await get("wiki/entries/\(id)", query: [URLQueryItem(name: "include", value: "sources,history,exposure")])
    }
    /// `GET /wiki/search`: the active entries a query finds in a space, each with why it matched, and the sections of
    /// its documents.
    public func wikiSearch(_ query: String, spaceID: String?) async throws -> WikiSearchResponse {
        var items = [URLQueryItem(name: "q", value: query), URLQueryItem(name: "include", value: "topics,docs")]
        if let spaceID { items.append(URLQueryItem(name: "space", value: spaceID)) }
        return try await getCancellable("wiki/search", query: items)
    }
    /// `GET /wiki/search?include=topics,space`: cross-space entry search for the ⌘K palette.
    public func wikiGlobalSearch(_ query: String) async throws -> WikiGlobalSearchResponse {
        let items = [URLQueryItem(name: "q", value: query), URLQueryItem(name: "include", value: "topics,space")]
        return try await getCancellable("wiki/search", query: items)
    }
    /// `POST /wiki/changesets/:id/decide`: the owner's answers to pending ops, one transaction;
    /// answers with the changeset as it now stands. Only this door decides — the runner door has none.
    public func decideWikiChangeset(_ id: String, _ req: WikiDecideRequest) async throws -> WikiChangeset {
        try await post("wiki/changesets/\(id)/decide", body: req)
    }
    /// `POST /wiki/spaces/:id/changesets`: the owner's own write, which applies at once.
    public func submitWikiChangeset(spaceID: String, _ req: WikiChangesetRequest) async throws -> WikiChangeResult {
        try await post("wiki/spaces/\(spaceID)/changesets", body: req)
    }
    /// `POST /wiki/spaces`: a wiki made by its owner — the space, with maintenance on and its plan's first draft asked
    /// for, in one request; answers with the space. Maintenance is refused to every session.
    public func createWikiSpace(_ req: WikiSpaceCreate) async throws -> WikiSpace {
        try await post("wiki/spaces", body: req)
    }
    /// `PATCH /wiki/spaces/:id`: the owner's settings — the review mode, Automatic's spot checks and
    /// maintenance; answers with the space as the server kept it. Refused to every session.
    public func updateWikiSpace(_ id: String, _ req: WikiSpaceUpdate) async throws -> WikiSpace {
        try await patch("wiki/spaces/\(id)", body: req)
    }
    /// `POST /wiki/spaces/:id/maintenance/probe`: which tier a workspace's folder would be read on, in the words the
    /// settings form draws under its picker (docs/wiki-repo-tiers-design.md §7.3). Refused to every session.
    public func probeWikiMaintenance(spaceID: String, workspaceID: String) async throws -> WikiRepoProbeAnswer {
        try await post("wiki/spaces/\(spaceID)/maintenance/probe", body: WikiWorkspaceAddRequest(workspaceId: workspaceID))
    }
    /// `POST /wiki/spaces/:id/maintenance/run`: Check again and run now — a run at once, counted against the day;
    /// `acceptFolder` is Use this folder. 409 WIKI_MAINTENANCE_RUNNING while another run has not ended.
    public func runWikiMaintenance(spaceID: String, acceptFolder: Bool) async throws -> WikiMaintenanceRunNow {
        try await post("wiki/spaces/\(spaceID)/maintenance/run", body: WikiMaintenanceRunRequest(acceptFolder: acceptFolder ? true : nil))
    }
    /// `GET /wiki/spaces/:id/workspaces`: who is in the wiki, and who can be added to it.
    public func wikiSpaceWorkspaces(_ spaceID: String) async throws -> WikiSpaceWorkspaces {
        try await get("wiki/spaces/\(spaceID)/workspaces")
    }
    /// `POST /wiki/spaces/:id/workspaces`: bring a workspace into the wiki, or back into it. Refused to every session.
    public func addWikiWorkspace(spaceID: String, workspaceID: String) async throws {
        _ = try await postRaw("wiki/spaces/\(spaceID)/workspaces", body: WikiWorkspaceAddRequest(workspaceId: workspaceID))
    }
    /// `DELETE /wiki/spaces/:id/workspaces/:workspaceId`: leave a workspace out of the wiki. Refused to every session.
    public func leaveWikiWorkspaceOut(spaceID: String, workspaceID: String) async throws {
        try await deleteRaw("wiki/spaces/\(spaceID)/workspaces/\(workspaceID)")
    }
    /// `DELETE /wiki/spaces/:id`: move a wiki to Trash, where it is kept 365 days (contract `space.trash`). Refused to
    /// every session, as the three Trash calls below are.
    public func moveWikiSpaceToTrash(_ id: String) async throws -> WikiTrashMove {
        try await delete("wiki/spaces/\(id)")
    }
    /// `POST /wiki/spaces/:id/restore`: bring a wiki back from Trash; answers it as `GET /wiki/spaces/:id` does. A 409's
    /// message says which newer wiki holds its repository, and what to do.
    public func restoreWikiSpace(_ id: String) async throws -> WikiSpace {
        try await postEmpty("wiki/spaces/\(id)/restore")
    }
    /// `DELETE /wiki/spaces/:id/purge`: delete a wiki in Trash for good. It leaves Trash at once; the server deletes what
    /// it holds in the background.
    public func purgeWikiSpace(_ id: String) async throws {
        try await deleteRaw("wiki/spaces/\(id)/purge")
    }
    /// `GET /wiki/trash`: the owner's wikis in Trash, the newest move first (contract `space.trash.list`).
    public func wikiTrash() async throws -> WikiTrash {
        try await get("wiki/trash")
    }
    /// `POST /wiki/entries/:id/confirm`: the owner vouching for what a review mode applied — the entry
    /// becomes Confirmed and is pushed from then on.
    public func confirmWikiEntry(_ id: String) async throws {
        try await postRaw("wiki/entries/\(id)/confirm", body: Optional<Empty>.none)
    }
    /// `POST /wiki/entries/:id/reject`: the owner taking back what a review mode applied, with a reason.
    public func rejectWikiEntry(_ id: String, reason: WikiRejectReason) async throws {
        try await postRaw("wiki/entries/\(id)/reject", body: WikiEntryRejectRequest(reason: reason))
    }
    /// `POST /wiki/changesets/:id/revert`: every op of one run its review mode applied that nobody has
    /// answered, taken back at once. Keyed by the run, so a second press answers with the first.
    public func revertWikiChangeset(_ id: String) async throws -> WikiRevertResult {
        try await postEmpty("wiki/changesets/\(id)/revert")
    }

    // MARK: wiki documents and the plan (criteria 9–11) — the user door, JWT only

    /// `GET /wiki/spaces/:id/docs`: the confirmed plan's categories → documents → sections, each saying
    /// whether it is written yet. `plan` is nil while no plan is confirmed: the Wiki reads by topic then.
    public func wikiDocs(spaceID: String) async throws -> WikiDocsDirectory {
        try await get("wiki/spaces/\(spaceID)/docs")
    }
    /// `GET /wiki/spaces/:id/docs/:slug`: one document, its sentences' marks and its footnotes resolved.
    /// A 404 is a document the confirmed plan does not have.
    public func wikiDoc(spaceID: String, slug: String) async throws -> WikiDoc {
        try await get("wiki/spaces/\(spaceID)/docs/\(slug)")
    }
    /// `GET /wiki/spaces/:id/doc-index`: every document, and every section title no other document shares.
    public func wikiDocIndex(spaceID: String) async throws -> WikiDocsIndex {
        try await get("wiki/spaces/\(spaceID)/doc-index")
    }
    /// `GET /wiki/spaces/:id/plan`: the version in force, the draft waiting, the proposals and the job.
    /// The owner's door only: a request with a session header is refused, and this client sends none.
    public func wikiPlan(spaceID: String) async throws -> WikiPlanState {
        try await get("wiki/spaces/\(spaceID)/plan")
    }
    /// `GET /wiki/spaces/:id/plan/versions`: every version, newest first — the version menu.
    public func wikiPlanVersions(spaceID: String) async throws -> WikiPlanVersions {
        try await get("wiki/spaces/\(spaceID)/plan/versions")
    }
    /// `GET /wiki/spaces/:id/plan/versions/:version`: one version, whole, whatever its status.
    public func wikiPlanVersion(spaceID: String, version: Int) async throws -> WikiPlanVersion {
        try await get("wiki/spaces/\(spaceID)/plan/versions/\(version)")
    }
    /// `POST /wiki/spaces/:id/plan/redraft`: ask for a draft — with instructions, a revision of the newest
    /// version. A draft that has not ended answers a second press.
    public func redraftWikiPlan(spaceID: String, instructions: String?) async throws -> WikiPlanRedraftResult {
        try await post("wiki/spaces/\(spaceID)/plan/redraft", body: WikiPlanRedraftRequest(instructions: instructions))
    }
    /// `POST /wiki/spaces/:id/plan/versions/:version/confirm`: the owner's confirmation of the draft.
    public func confirmWikiPlan(spaceID: String, version: Int) async throws -> WikiPlanVersion {
        try await post("wiki/spaces/\(spaceID)/plan/versions/\(version)/confirm", body: [String: String]())
    }
    /// `POST /wiki/spaces/:id/plan/edits`: one document or section as the owner rewrote it, in the draft's
    /// shape — a new draft, which goes through the gate again (422 `WIKI_PLAN_GATE` with every error).
    public func editWikiPlan(spaceID: String, _ req: WikiPlanEditRequest) async throws -> WikiPlanVersion {
        try await post("wiki/spaces/\(spaceID)/plan/edits", body: req)
    }
    /// `POST /wiki/plan-proposals/:id/decide`: accept (a new draft, over the newest version) or reject.
    public func decideWikiPlanProposal(_ id: String, _ req: WikiPlanDecideRequest) async throws -> WikiPlanDecisionResult {
        try await post("wiki/plan-proposals/\(id)/decide", body: req)
    }

    // MARK: the wiki chat (contract `chat`) — the user door, JWT only

    /// `GET /wiki/spaces/:id/chats`: the space's chats newest first, the round button's three counts, and where a
    /// new chat runs — the remembered workspace as it stands and the ones it could be.
    public func wikiChats(spaceID: String) async throws -> WikiChatList {
        try await get("wiki/spaces/\(spaceID)/chats")
    }
    /// One page of the history (contract `chat.list.page`, board 45 ④): the chats whose title holds `q`, `offset`
    /// passed over. The counts come back over every chat.
    public func wikiChats(spaceID: String, q: String, offset: Int) async throws -> WikiChatList {
        var query: [URLQueryItem] = []
        let words = q.trimmingCharacters(in: .whitespacesAndNewlines)
        if !words.isEmpty { query.append(URLQueryItem(name: "q", value: words)) }
        if offset > 0 { query.append(URLQueryItem(name: "offset", value: String(offset))) }
        return try await get("wiki/spaces/\(spaceID)/chats", query: query)
    }
    /// `POST /wiki/spaces/:id/chats`: a chat made with the owner's first words, word for word, its first turn filed
    /// under the client's UUID; the page and the selection ride beside the words (`wikiContext`).
    public func createWikiChat(spaceID: String, _ req: WikiChatCreateRequest) async throws -> WikiChatCreateAnswer {
        try await post("wiki/spaces/\(spaceID)/chats", body: req)
    }
    // MARK: Drive chat (src/shared/src/driveChat.ts; apiserver drive/drive-chat.controller.ts, drive-chat-changes.controller.ts)

    /// `GET /drive/chats`: the owner's Drive chats, a page at a time (`q`, `offset`), the button's counts over all of them
    /// and the workspace a new one runs in.
    public func driveChats(q: String = "", offset: Int = 0) async throws -> DriveChatList {
        var query: [URLQueryItem] = []
        let words = q.trimmingCharacters(in: .whitespacesAndNewlines)
        if !words.isEmpty { query.append(URLQueryItem(name: "q", value: words)) }
        if offset > 0 { query.append(URLQueryItem(name: "offset", value: String(offset))) }
        return try await get("drive/chats", query: query)
    }
    /// `POST /drive/chats`: a chat made with the owner's first words, its first turn filed under the client's UUID.
    public func createDriveChat(_ req: DriveChatCreateRequest) async throws -> DriveChatCreateAnswer {
        try await post("drive/chats", body: req)
    }
    /// `GET /drive/chats/:id/groups`: what each of the chat's turns changed, oldest first.
    public func driveChatGroups(sessionID: String) async throws -> [DriveChatChangeGroup] {
        let read: DriveChatGroups = try await get("drive/chats/\(sessionID)/groups")
        return read.groups
    }
    /// `POST /drive/chats/:id/groups/:groupId/undo` or `/apply`.
    public func pressDriveChatGroup(sessionID: String, groupID: String, apply: Bool) async throws -> DriveChatChangeGroup {
        try await postEmpty("drive/chats/\(sessionID)/groups/\(groupID)/\(apply ? "apply" : "undo")")
    }
    /// `GET /drive/chats/:id/questions`: the overwrites the chat asked the owner about.
    public func driveChatQuestions(sessionID: String) async throws -> [DriveChatQuestion] {
        let read: DriveChatQuestions = try await get("drive/chats/\(sessionID)/questions")
        return read.questions
    }
    /// `POST /drive/chats/:id/questions/:questionId { choice }`: Keep both or Replace.
    public func answerDriveChatQuestion(sessionID: String, questionID: String,
                                        _ choice: DriveChatQuestion.Choice) async throws -> DriveChatQuestion {
        try await post("drive/chats/\(sessionID)/questions/\(questionID)", body: DriveChatAnswerRequest(choice: choice))
    }
    /// `GET /wiki/chats/:id/drafts`: every card of a chat (its session id), oldest first.
    public func wikiChatDrafts(sessionID: String) async throws -> WikiChatDrafts {
        try await get("wiki/chats/\(sessionID)/drafts")
    }
    /// `GET /wiki/chat-drafts/:id`: one card, its state derived on the read.
    public func wikiChatDraft(_ id: String) async throws -> WikiChatDraftView {
        try await get("wiki/chat-drafts/\(id)")
    }
    /// `POST /wiki/chat-drafts/:id/<press>`: Apply, Discard, Undo, Try again (retry) or seen — the owner's presses,
    /// which only the interactive credential makes. Edit carries a body: `editWikiChatDraft`.
    public func pressWikiChatDraft(_ id: String, _ press: WikiChatPress) async throws -> WikiChatPressAnswer {
        try await postEmpty("wiki/chat-drafts/\(id)/\(press.rawValue)")
    }
    /// `POST /wiki/chat-drafts/:id/edit`: the owner's version laid over the card's ops, applied as Review's Edit.
    public func editWikiChatDraft(_ id: String, _ req: WikiChatEditRequest) async throws -> WikiChatPressAnswer {
        try await post("wiki/chat-drafts/\(id)/edit", body: req)
    }
    /// `GET /wiki/spaces/:id/docs/:slug/sections/:key/versions`: the versions a section kept, newest first, each
    /// compared sentence by sentence with the text that replaced it — what See changes draws.
    public func wikiDocSectionVersions(spaceID: String, slug: String, key: String) async throws -> WikiDocSectionVersions {
        try await get("wiki/spaces/\(spaceID)/docs/\(slug)/sections/\(key)/versions")
    }

    /// Control-plane–configured model providers (GET /api/providers): enabled only, de-sensitized
    /// (no key/baseUrl). Merged into the composer and agent Runtime picker alongside built-ins.
    public func providers() async throws -> [ConfiguredProvider] { try await get("providers") }
    public func personalProviders() async throws -> [ConfiguredProvider] { try await get("providers/mine") }
    /// Every provider with its models' SubAgent tiers and prices (GET /providers/subagent-tiers): the
    /// Providers page's Model tiers table and the SubAgents settings' provider list.
    public func subagentTiers() async throws -> SubagentTiersResponse { try await get("providers/subagent-tiers") }
    /// How each model's SubAgent runs went since `since` (GET /tasks/model-routing/report/subagents): the Model routing
    /// page's runs beside each model's tier. Nil `since` is All time.
    /// `agentId` narrows the runs to one workspace's (the web's Agent filter); nil reads every workspace's.
    public func subagentRoutingReport(since: String?, agentId: String? = nil) async throws -> SubagentRoutingReport {
        var query: [URLQueryItem] = []
        if let since { query.append(URLQueryItem(name: "since", value: since)) }
        if let agentId { query.append(URLQueryItem(name: "agentId", value: agentId)) }
        return try await get("tasks/model-routing/report/subagents", query: query)
    }
    /// The task runs' report for the same period and workspace (GET /tasks/model-routing/report): the Model routing
    /// page's count of runs sent to a subscription behind pace.
    public func taskRoutingReport(since: String?, agentId: String? = nil) async throws -> TaskRoutingReport {
        var query: [URLQueryItem] = []
        if let since { query.append(URLQueryItem(name: "since", value: since)) }
        if let agentId { query.append(URLQueryItem(name: "agentId", value: agentId)) }
        return try await get("tasks/model-routing/report", query: query)
    }
    /// Set or clear (nil) the owner's tier for one model, at the path SubagentSettings.tierPath names: a key of
    /// their own, or a built-in engine's catalogue.
    public func setModelTier(path: String, model: String, tier: String?) async throws {
        _ = try await send(makeRequest(path, method: "PATCH", body: ProviderModelTierUpdate(model: model, tier: tier)))
    }

    /// The whole DeepSeek account's balance behind one of the account's own DeepSeek keys (GET
    /// /api/providers/mine/:id/balance), read by the server with the stored key, which never comes here.
    /// `refresh` asks DeepSeek again instead of taking the server's last read; the server lets that
    /// through at most once per 10 s for a key.
    public func providerBalance(_ id: String, refresh: Bool = false) async throws -> ProviderBalance {
        try await get("providers/mine/\(id)/balance", query: refresh ? [URLQueryItem(name: "refresh", value: "1")] : [])
    }

    /// Change one of the account's own keys (PATCH /api/providers/mine/:id): only the fields the edit carries.
    public func updatePersonalProvider(_ id: String, _ edit: ProviderKeyEdit) async throws {
        _ = try await send(makeRequest("providers/mine/\(id)", method: "PATCH", body: edit))
    }

    /// Delete one of the account's own keys (DELETE /api/providers/mine/:id).
    public func deletePersonalProvider(_ id: String) async throws { try await deleteRaw("providers/mine/\(id)") }

    /// Test a key before it is saved (POST /api/providers/test): one tiny request to its endpoint with the key
    /// typed. Saves nothing (docs/mocks/provider-connect-fix-with-agent).
    public func testProvider(_ request: ProviderTestRequest) async throws -> ProviderTestAnswer {
        try await post("providers/test", body: request)
    }

    /// Test one of the account's own saved keys with the key it holds, turned off or not (POST
    /// /api/providers/mine/:id/test): Test and enable asks it before turning a key back on. Changes nothing.
    public func testPersonalProvider(_ id: String) async throws -> ProviderTestAnswer {
        try await post("providers/mine/\(id)/test", body: Empty())
    }

    /// Check Again on one of the account's own Cursor keys (POST /api/providers/mine/:id/key-check): one
    /// of its runners asks Cursor CLI's `agent models` with the key, which never comes here, and the
    /// answer is kept on the key when it can be.
    public func recheckCursorKey(_ id: String) async throws -> CursorKeyRecheckAnswer {
        try await post("providers/mine/\(id)/key-check", body: Empty())
    }

    /// The caller's account pools (GET /api/providers/pools), which the catalogue above doesn't
    /// list: each with its members, their own quota and where each stands. A pool this build can't
    /// read is left out rather than failing the list.
    public func providerPools() async throws -> [ProviderPool] {
        let pools: [LossyDecodable<ProviderPool>] = try await get("providers/pools")
        return pools.compactMap(\.value)
    }

    /// Delete one of the caller's own pools: its members stay as they are, and a Codex pool's ChatGPT
    /// sign-in goes from the server with it.
    public func deleteProviderPool(_ id: String) async throws { try await deleteRaw("providers/pools/\(id)") }

    public func pausePoolMember(poolID: String, memberID: String, durationMinutes: Int?) async throws {
        try await postRaw("providers/pools/\(poolID)/members/\(memberID)/pause",
                          body: AccountPauseRequest(durationMinutes: durationMinutes))
    }

    // MARK: a Codex pool of one's own — its ChatGPT account (migration 0323)

    /// Start "Sign in with ChatGPT": the server runs the official codex CLI's device flow and answers
    /// with the page to open and the one-time code to enter there. A second start replaces the first.
    public func startCodexLogin(poolID: String) async throws -> CodexLoginAttempt {
        try await postEmpty("providers/pools/\(poolID)/codex-login")
    }
    /// Where the sign-in stands; the first poll after the code was approved stores the account.
    public func pollCodexLogin(poolID: String) async throws -> CodexLoginPoll {
        try await get("providers/pools/\(poolID)/codex-login")
    }
    /// Give the sign-in up: the CLI waiting on the code is stopped, and nothing is stored.
    @discardableResult
    public func cancelCodexLogin(poolID: String) async throws -> CodexLoginPoll {
        try await delete("providers/pools/\(poolID)/codex-login")
    }
    /// Sign one of the pool's accounts out, named by its fingerprint (`…AB12`, as every response names
    /// it): the server deletes the sign-in it held, and the pool's other accounts stay.
    @discardableResult
    public func signOutCodexLogin(poolID: String, fingerprint: String) async throws -> CodexLoginSignOut {
        try await delete("providers/pools/\(poolID)/codex-login/account",
                         query: [URLQueryItem(name: "fingerprint", value: fingerprint)])
    }

    // MARK: shared pools (GET/POST/PATCH/DELETE /api/providers/shared-pools)

    /// The shared pools the caller is in, each as they read it. A pool they are not in is not listed,
    /// and every route below answers 404 for it. Every write answers with the pool as it now stands.
    public func sharedPools() async throws -> [SharedPool] {
        let pools: [LossyDecodable<SharedPool>] = try await get("providers/shared-pools")
        return pools.compactMap(\.value)
    }
    /// One pool as the caller reads it — how a Codex pool of their own, which the list above leaves out
    /// (it is on their providers), has its people and keys read (migration 0358).
    public func sharedPool(_ id: String) async throws -> SharedPool { try await get("providers/shared-pools/\(id)") }
    public func updateSharedPool(_ id: String, _ req: UpdateSharedPoolRequest) async throws -> SharedPool {
        try await patch("providers/shared-pools/\(id)", body: req)
    }
    public func deleteSharedPool(_ id: String) async throws { try await deleteRaw("providers/shared-pools/\(id)") }
    public func leaveSharedPool(_ id: String) async throws {
        try await postRaw("providers/shared-pools/\(id)/leave", body: Optional<Empty>.none)
    }
    public func addSharedPoolPerson(_ id: String, _ req: AddSharedPoolPersonRequest) async throws -> SharedPool {
        try await post("providers/shared-pools/\(id)/people", body: req)
    }
    public func updateSharedPoolPerson(_ id: String, userID: String,
                                       _ req: UpdateSharedPoolPersonRequest) async throws -> SharedPool {
        try await patch("providers/shared-pools/\(id)/people/\(userID)", body: req)
    }
    public func removeSharedPoolPerson(_ id: String, userID: String) async throws -> SharedPool {
        try await delete("providers/shared-pools/\(id)/people/\(userID)")
    }
    public func addPoolKey(poolID: String, _ req: AddPoolKeyRequest) async throws -> SharedPool {
        try await post("providers/shared-pools/\(poolID)/keys", body: req)
    }
    public func updatePoolKey(poolID: String, keyID: String, _ req: UpdatePoolKeyRequest) async throws -> SharedPool {
        try await patch("providers/shared-pools/\(poolID)/keys/\(keyID)", body: req)
    }
    public func replacePoolKey(poolID: String, keyID: String, _ req: ReplacePoolKeyRequest) async throws -> SharedPool {
        try await put("providers/shared-pools/\(poolID)/keys/\(keyID)/secret", body: req)
    }
    public func removePoolKey(poolID: String, keyID: String) async throws -> SharedPool {
        try await delete("providers/shared-pools/\(poolID)/keys/\(keyID)")
    }

    public func runners() async throws -> [Runner] { try await get("runners") }
    public func runner(_ id: String) async throws -> Runner { try await get("runners/\(id)") }
    /// A machine's CPU, memory and disk now and over the last hour (`MachineResources`).
    public func runnerResources(_ id: String) async throws -> RunnerResourcesAnswer {
        try await get("runners/\(id)/resources")
    }

    // MARK: directory probe relay (docs/first-workspace-contract.md §2)

    /// Ask what is at `path` on a machine: one question per machine, which replaces the one before.
    /// Refused while the machine is offline. The runner answers on a later heartbeat.
    public func askDirProbe(runnerID: String, path: String) async throws {
        let _: DirProbeAnswer = try await post("runners/\(runnerID)/dir-probe", body: DirProbeQuestion(path: path))
    }

    /// Read the answer about `path`: `pending` while the runner is looking, `done` with its result, and
    /// `idle` once the question has been replaced — an answer is only ever returned for its own path.
    public func readDirProbe(runnerID: String, path: String) async throws -> DirProbeAnswer {
        try await getCancellable("runners/\(runnerID)/dir-probe", query: [URLQueryItem(name: "path", value: path)])
    }

    // MARK: GitHub (docs/github-workspace-design.md §5.2, §5.3)

    /// `GET /integrations/github`: whether the deployment has the App, and the account's connection.
    public func githubIntegration() async throws -> GithubIntegration {
        try await get("integrations/github")
    }

    /// `GET /integrations/github/repos?q=`: the repositories the person can pick, most recently pushed first.
    public func githubRepositories(query: String) async throws -> GithubRepositoryPage {
        try await getCancellable("integrations/github/repos",
                                 query: query.isEmpty ? [] : [URLQueryItem(name: "q", value: query)])
    }

    /// `GET /integrations/github/repos/:id/branches`: asked only once Other branch is opened.
    public func githubBranches(repoID: Int64) async throws -> GithubBranches {
        try await getCancellable("integrations/github/repos/\(repoID)/branches")
    }

    /// `GET /integrations/github/start?return=`: where to send the person to sign in to GitHub. `returnTo` is the
    /// Orbit path the callback comes back to.
    public func githubStart(returnTo: String) async throws -> URL {
        let start: GithubStart = try await get("integrations/github/start",
                                               query: [URLQueryItem(name: "return", value: returnTo)])
        guard let url = URL(string: start.authorizationUrl) else { throw URLError(.badURL) }
        return url
    }

    /// `DELETE /integrations/github`: forget the connection; answers the view as it now stands.
    public func disconnectGithub() async throws -> GithubIntegration {
        try await delete("integrations/github")
    }

    // MARK: Feishu (docs/feishu-bot-design.md §4.1, §5, §8.1, §14)

    /// `GET /integrations/feishu`: the administrators' switch and the account's app, never its App Secret.
    public func feishuIntegration() async throws -> FeishuIntegration {
        try await get("integrations/feishu")
    }

    /// `PUT /integrations/feishu`: connect an app, or replace the one connected. Saved only once Feishu takes the pair.
    public func connectFeishu(platform: FeishuPlatform, appID: String, appSecret: String) async throws -> FeishuIntegration {
        try await put("integrations/feishu",
                      body: ["platform": platform.rawValue, "appId": appID, "appSecret": appSecret])
    }

    /// `PATCH /integrations/feishu`: the app's switches and its default workspace (null clears it).
    public func changeFeishu(_ change: [String: JSONValue]) async throws -> FeishuIntegration {
        try await patch("integrations/feishu", body: change)
    }

    /// `PUT /integrations/feishu/access`: who can use the bot.
    public func saveFeishuAccess(_ access: FeishuAccessSettings) async throws -> FeishuIntegration {
        try await put("integrations/feishu/access", body: access.change)
    }

    public func removeFeishu() async throws -> FeishuIntegration {
        try await delete("integrations/feishu")
    }

    public func feishuConnectCode() async throws -> FeishuConnectCode {
        try await postEmpty("integrations/feishu/connect-codes")
    }

    public func disconnectFeishuOwner() async throws -> FeishuIntegration {
        try await delete("integrations/feishu/owner")
    }

    public func sendFeishuTest() async throws {
        try await postRaw("integrations/feishu/test", body: Optional<Empty>.none)
    }

    public func feishuChats() async throws -> FeishuChatRoutes {
        try await get("integrations/feishu/chats")
    }

    public func setFeishuChat(_ id: String, enabled: Bool) async throws -> FeishuChatRoute {
        try await patch("integrations/feishu/chats/\(id)", body: ["enabled": enabled])
    }

    public func removeFeishuChat(_ id: String) async throws {
        try await deleteRaw("integrations/feishu/chats/\(id)")
    }

    /// `POST /integrations/feishu/agent-setup`: a session with Orbit Cloud Browser that sets the app up.
    public func startFeishuAgentSetup() async throws -> FeishuAgentSetup {
        try await postEmpty("integrations/feishu/agent-setup")
    }

    /// `GET /integrations/feishu/setup-sessions/:userCode`: what an agent staged under a setup code.
    public func feishuSetupRequest(code: String) async throws -> FeishuSetupRequest {
        try await get("integrations/feishu/setup-sessions/\(code)")
    }

    public func approveFeishuSetup(code: String, appSecret: String, confirmReplace: Bool) async throws -> FeishuIntegration {
        var body: [String: JSONValue] = ["appSecret": .string(appSecret)]
        if confirmReplace { body["confirmReplace"] = .bool(true) }
        return try await post("integrations/feishu/setup-sessions/\(code)/approve", body: body)
    }

    public func denyFeishuSetup(code: String) async throws {
        try await postRaw("integrations/feishu/setup-sessions/\(code)/deny", body: Optional<Empty>.none)
    }

    /// `POST /workspaces/:id/clone/retry`: a FAILED clone goes back to PENDING, and the runner is told.
    public func retryClone(workspaceID: String) async throws -> CloneRetryAnswer {
        try await post("workspaces/\(workspaceID)/clone/retry", body: [String: String]())
    }

    // MARK: the Orbit Assistant (apiserver help/help-ask.controller.ts; web lib/help/helpAsk.ts)

    /// Ask the first question of a new conversation; the server answers it by itself.
    public func createHelpAsk(_ body: HelpAskCreateBody) async throws -> HelpAskCreated {
        try await post("help/ask", body: body)
    }

    public func helpAskConversations() async throws -> HelpAskList { try await get("help/ask/conversations") }

    public func helpAsk(_ id: String) async throws -> HelpAskConversation { try await get("help/ask/\(id)") }

    /// A follow-up, with at most `HelpAskLogic.maxImages` images. Answers with the conversation, working.
    public func followUpHelpAsk(_ id: String, content: String, attachmentIds: [String] = []) async throws -> HelpAskConversation {
        try await post("help/ask/\(id)/messages",
                       body: HelpAskFollowUpBody(content: content, attachmentIds: attachmentIds.isEmpty ? nil : attachmentIds))
    }

    /// Carry out a change the assistant proposed: only ever the person's own press.
    public func approveGuideAction(askID: String, actionID: String) async throws -> HelpAskConversation {
        try await postEmpty("help/ask/\(askID)/actions/\(actionID)/approve")
    }

    public func dismissGuideAction(askID: String, actionID: String) async throws -> HelpAskConversation {
        try await postEmpty("help/ask/\(askID)/actions/\(actionID)/dismiss")
    }

    /// Ask a machine to run the named checks and hold the result for the person to read.
    public func collectGuideChecks(askID: String, _ body: GuideCheckCollectBody) async throws -> GuideCheck {
        try await post("help/ask/\(askID)/checks", body: body)
    }

    /// Give the assistant what a machine collected. Answers with the conversation, working.
    public func sendGuideChecks(askID: String, checkID: String) async throws -> HelpAskConversation {
        try await postEmpty("help/ask/\(askID)/checks/\(checkID)/send")
    }

    /// Delete what a machine collected, unsent.
    public func discardGuideChecks(askID: String, checkID: String) async throws -> GuideCheck {
        try await postEmpty("help/ask/\(askID)/checks/\(checkID)/discard")
    }

    public func helpAskStuck(_ id: String) async throws -> HelpAskStuck { try await get("help/ask/\(id)/stuck") }

    /// Records that the person chose to say more from Still stuck.
    public func recordHelpAskRetry(_ id: String) async throws {
        try await postRaw("help/ask/\(id)/stuck", body: ["choice": "retry"])
    }

    /// Still stuck → Ask your admin: the conversation, as a task in an admin's own list.
    public func askAdmin(helpAskID id: String) async throws -> HelpAskAdminResult {
        try await postEmpty("help/ask/\(id)/admin")
    }

    /// Send the admins a report the assistant drafted, as the person edited it.
    public func sendGuideFeedback(askID: String, feedbackID: String, _ body: GuideFeedbackSendBody) async throws -> HelpAskConversation {
        try await post("help/ask/\(askID)/feedback/\(feedbackID)", body: body)
    }

    /// The person's reply to the admins, on the card of a report they sent.
    public func replyToFeedback(askID: String, feedbackID: String, note: String) async throws -> HelpAskConversation {
        try await post("help/ask/\(askID)/feedback/\(feedbackID)/replies", body: FeedbackReplyBody(note: note))
    }

    /// Send a reply the assistant drafted, as the person edited it, to the report it is about.
    public func sendGuideReply(askID: String, replyID: String, _ body: GuideReplySendBody) async throws -> HelpAskConversation {
        try await post("help/ask/\(askID)/replies/\(replyID)", body: body)
    }

    /// The person's reports with updates they have not read.
    public func unreadFeedbackUpdates() async throws -> FeedbackUnreadList { try await get("help/ask/updates") }

    /// The person has read a report's updates up to this one.
    public func readFeedbackUpdates(askID: String, feedbackID: String, updateID: String) async throws {
        try await postRaw("help/ask/\(askID)/feedback/\(feedbackID)/updates/\(updateID)/read", body: Optional<Empty>.none)
    }

    /// Did this answer it? `answerID` is `HelpAskLogic.answerID`.
    public func voteHelpAnswer(_ answerID: String, helpful: Bool) async throws {
        try await postRaw("help/feedback", body: HelpVoteBody(kind: "answer", id: answerID, helpful: helpful))
    }

    /// The help library's articles, in the language they are read in.
    public func helpIndex(language: UiLanguage = .en) async throws -> HelpIndex {
        try await get("help", query: language == .en ? [] : [URLQueryItem(name: "lang", value: language.rawValue)])
    }

    /// Upload an image for a question. A conversation is the person's own whichever account the app is in, and so are
    /// its images: both calls leave out the account header.
    public func uploadHelpAskImage(filename: String, mimeType: String, data: Data) async throws -> String {
        try await personal.uploadAttachment(sessionID: nil, filename: filename, mimeType: mimeType, data: data)
    }

    /// The bytes of an image a question or a report carries.
    public func helpAskImage(_ id: String) async throws -> Data { try await personal.downloadAttachment(id) }

    /// This client in the person's own account.
    private var personal: APIClient {
        account == nil ? self : APIClient(baseURL: baseURL, tokenStore: tokenStore, account: nil, session: session)
    }

    private struct HelpAskFollowUpBody: Encodable { let content: String; let attachmentIds: [String]? }
    private struct HelpVoteBody: Encodable { let kind: String; let id: String; let helpful: Bool }

    // MARK: managed runner (docs/managed-runner-design.md, "Server and three client interfaces")

    /// `GET /api/auth/capabilities`. A server from before the feature answers 404: nil, which is no
    /// capability rather than an error. Reading it allocates nothing.
    public func serverCapabilities() async throws -> ServerCapabilities? {
        do {
            let capabilities: ServerCapabilities = try await get("auth/capabilities")
            return capabilities
        } catch APIError.http(404, _) {
            return nil
        }
    }
    /// The owner's managed runner, or the Team Cloud Machine `teamRunnerID` names.
    private static func managedPath(_ teamRunnerID: String?) -> String {
        teamRunnerID.map { "runners/\($0)/managed" } ?? "managed-runner"
    }
    /// `GET /api/managed-runner`: the owner's mapping as stored and derived, allocating nothing.
    public func managedRunnerStatus(team teamRunnerID: String? = nil) async throws -> ManagedRunnerStatus {
        try await get(Self.managedPath(teamRunnerID))
    }
    /// `GET /api/free-model-trial`: whether the account has a model of its own, asked of one of its machines.
    public func freeModelTrial(runnerID: String) async throws -> FreeModelTrial {
        try await get("free-model-trial", query: [URLQueryItem(name: "runnerId", value: runnerID)])
    }
    /// Retry a FAILED managed runner the server allows it for: the revision it was read at, and one
    /// key per press, so a resent request is the same request. Answers 202 with the status.
    public func retryManagedRunner(revision: Int, team teamRunnerID: String? = nil,
                                   idempotencyKey: String = UUID().uuidString) async throws -> ManagedRunnerStatus {
        try await post(Self.managedPath(teamRunnerID) + "/retry",
                       body: ManagedRunnerWriteRequest(idempotencyKey: idempotencyKey, revision: revision))
    }
    /// Wake the owner's managed runner where the server offers it (`actions.canWake`).
    public func wakeManagedRunner(team teamRunnerID: String? = nil,
                                  idempotencyKey: String = UUID().uuidString) async throws -> ManagedRunnerStatus {
        try await post(Self.managedPath(teamRunnerID) + "/wake", body: ManagedRunnerWriteRequest(idempotencyKey: idempotencyKey))
    }
    /// Put the Team Cloud Machine to sleep where the server offers it (`actions.canSleep`).
    public func sleepManagedRunner(team teamRunnerID: String, revision: Int,
                                   idempotencyKey: String = UUID().uuidString) async throws -> ManagedRunnerStatus {
        try await post(Self.managedPath(teamRunnerID) + "/sleep",
                       body: ManagedRunnerWriteRequest(idempotencyKey: idempotencyKey, revision: revision))
    }
    /// Update Now for the owner's Orbit Cloud runner. A busy runner answers 409 `MANAGED_RUNNER_BUSY` (see
    /// `ManagedRunnerUpdateNow.busy`) unless `interruptTurns` is true.
    public func updateManagedRunnerNow(interruptTurns: Bool, team teamRunnerID: String? = nil) async throws -> ManagedRunnerStatus {
        try await post(Self.managedPath(teamRunnerID) + "/update-now", body: ManagedRunnerUpdateNowRequest(interruptTurns: interruptTurns))
    }
    /// Ask for the owner's managed runner where the server offers one (`actions.canEnsure`).
    public func ensureManagedRunner(idempotencyKey: String = UUID().uuidString) async throws -> ManagedRunnerStatus {
        try await post("managed-runner/ensure", body: ManagedRunnerWriteRequest(idempotencyKey: idempotencyKey))
    }
    /// The active and latest Codex reset-credit operations for a runner.
    public func codexRateLimitResetOperations(runnerID: String) async throws -> CodexRateLimitResetOperations {
        try await get("runners/\(runnerID)/codex-rate-limit-reset")
    }
    /// Read one reset-credit operation while the runner carries it through consume/refresh.
    public func codexRateLimitResetOperation(runnerID: String,
                                             operationID: String) async throws -> CodexRateLimitResetOperation {
        try await get("runners/\(runnerID)/codex-rate-limit-reset/\(operationID)")
    }
    /// Confirm one earned reset credit for the runner's default Codex account.
    public func createCodexRateLimitReset(runnerID: String,
                                          _ request: CreateCodexRateLimitResetRequest) async throws -> CreateCodexRateLimitResetResponse {
        try await post("runners/\(runnerID)/codex-rate-limit-reset", body: request)
    }
    public func updateRunner(_ id: String, _ req: UpdateRunnerRequest) async throws -> Runner { try await patch("runners/\(id)", body: req) }
    /// Persist the list's drag order. The server answers with the full order, with omitted runners
    /// appended and foreign ids dropped.
    @discardableResult
    public func reorderRunners(_ ids: [String]) async throws -> [Runner] {
        try await post("runners/reorder", body: ReorderRunnersRequest(ids: ids))
    }
    public func rotateRunnerToken(_ id: String) async throws -> RotateTokenResponse { try await postEmpty("runners/\(id)/rotate-token") }
    public func deleteRunner(_ id: String) async throws { try await deleteRaw("runners/\(id)") }
    /// What a runner of the person's own does for each team they are in. Any other runner answers 404.
    public func runnerTeams(_ id: String) async throws -> RunnerTeamsAnswer { try await get("runners/\(id)/teams") }
    /// Add the runner to a team, or open it to the rest of the team or close it again.
    public func putRunnerTeam(_ id: String, team: String, opened: Bool) async throws -> RunnerTeamView {
        struct Request: Encodable { let opened: Bool }
        return try await put("runners/\(id)/teams/\(team)", body: Request(opened: opened))
    }
    /// Take the runner back from a team.
    public func takeRunnerBack(_ id: String, team: String) async throws -> RunnerTeamView {
        try await delete("runners/\(id)/teams/\(team)")
    }
    /// Assign a team's Cloud Machine to a member; nil, sent as a null, to nobody.
    public func assignRunner(_ id: String, userID: String?) async throws -> RunnerAssigneeAnswer {
        struct Request: Encodable {
            let userId: String?
            enum CodingKeys: CodingKey { case userId }
            func encode(to encoder: Encoder) throws {
                var fields = encoder.container(keyedBy: CodingKeys.self)
                try fields.encode(userId, forKey: .userId)
            }
        }
        return try await put("runners/\(id)/assignee", body: Request(userId: userID))
    }
    public func createEnrollmentToken(_ req: CreateEnrollmentTokenRequest) async throws -> EnrollmentTokenInfo { try await post("runners/enrollment-tokens", body: req) }
    public func enrollmentTokens() async throws -> [EnrollmentTokenInfo] { try await get("runners/enrollment-tokens") }

    /// The runner release the instance publishes, from `<instance>/dl/version.json` — the manifest a
    /// runner's own updater reads (selfupdate.go). `baseURL` is the instance address without `/api`
    /// (`makeRequest` appends `api/…` to it), so the manifest sits directly under it, beside `api/`.
    /// A missing or unreadable manifest is ordinary — the fleet's own versions still say what the
    /// latest is (`RunnerAttention.latestRunnerVersion`) — so every failure is nil, never a throw.
    public func runnerReleaseVersion() async -> String? {
        var request = URLRequest(url: baseURL.appendingPathComponent("dl/version.json"))
        request.httpMethod = "GET"
        request.setValue(Self.clientHeader, forHTTPHeaderField: "X-Orbit-Client")
        request.setValue(UiLanguageCache.resolved(for: baseURL).rawValue, forHTTPHeaderField: "X-Orbit-Locale")
        guard let (data, status) = try? await rawSend(request, cancellationAware: true),
              (200..<300).contains(status),
              let manifest = try? decoder.decode(RunnerReleaseManifest.self, from: data),
              let version = manifest.version?.trimmingCharacters(in: .whitespacesAndNewlines),
              !version.isEmpty else { return nil }
        return version
    }

    /// The runner for `platformKey`, fetched the way `orbit upgrade` fetches it: the manifest at
    /// `<instance>/dl/version.json`, then `orbit-<platformKey>.gz` beside it, whose bytes must hash
    /// to the sha256 the manifest publishes for that platform (`RunnerDownload`). Returns the
    /// verified `.gz`; every failure is a `RunnerDownloadError`. A manifest with nothing to check
    /// against stops it before the binary is downloaded at all.
    public func downloadRunner(platformKey: String) async throws -> Data {
        let manifestURL = baseURL.appendingPathComponent("dl/version.json")
        let manifest = try await dlFile(manifestURL)
        let expected = try RunnerDownload.expectedSHA256(manifest: manifest, platformKey: platformKey,
                                                         manifestURL: manifestURL)
        let asset = RunnerDownload.assetName(platformKey: platformKey)
        let gzip = try await dlFile(baseURL.appendingPathComponent("dl/\(asset)"))
        try RunnerDownload.verify(gzip, sha256: expected, name: asset)
        return gzip
    }

    /// One file under /dl, never from the URL cache: a stale manifest beside a fresh binary would
    /// fail the digest check for a reason nobody could act on.
    private func dlFile(_ url: URL) async throws -> Data {
        var request = URLRequest(url: url)
        request.httpMethod = "GET"
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue(Self.clientHeader, forHTTPHeaderField: "X-Orbit-Client")
        request.setValue(UiLanguageCache.resolved(for: baseURL).rawValue, forHTTPHeaderField: "X-Orbit-Locale")
        guard let (data, status) = try? await rawSend(request, cancellationAware: true) else {
            throw RunnerDownloadError.unreachable(url)
        }
        guard status == 200 else { throw RunnerDownloadError.http(url, status: status) }
        return data
    }

    public func startEngineUpdate(_ id: String) async throws -> RunnerInstallState {
        try await postEmpty("runners/\(id)/engine-update")
    }

    public func installAntigravity(_ runnerID: String) async throws -> RunnerInstallState {
        struct Request: Encodable { let engine = "antigravity" }
        return try await post("runners/\(runnerID)/install", body: Request())
    }

    /// Install the pinned DeepSeek Harness CLI on a runner (the same relay; engine `dsh`).
    public func installDsh(_ runnerID: String) async throws -> RunnerInstallState {
        struct Request: Encodable { let engine = "dsh" }
        return try await post("runners/\(runnerID)/install", body: Request())
    }

    /// Install one engine's CLI on the runner (POST /runners/:id/install) — what an engine's page offers
    /// for an engine the machine doesn't have, as the web's engine row does.
    public func installEngine(_ runnerID: String, engine: String) async throws -> RunnerInstallState {
        struct Request: Encodable { let engine: String }
        return try await post("runners/\(runnerID)/install", body: Request(engine: engine))
    }

    /// Cancel an engine install in flight, or dismiss a failed install / finished engine update report
    /// (DELETE /runners/:id/install).
    public func cancelRunnerInstall(_ runnerID: String) async throws {
        try await deleteRaw("runners/\(runnerID)/install")
    }

    @discardableResult
    public func refreshRunnerModels(_ id: String) async throws -> RunnerModelRefresh {
        try await postEmpty("runners/\(id)/refresh-models")
    }

    /// Update Runner Now: the runner runs its release check at once rather than at its next periodic
    /// one. Refused for a runner that is offline or too old to report its updates.
    @discardableResult
    public func requestRunnerSelfUpdate(_ id: String) async throws -> RunnerSelfUpdateRequest {
        try await postEmpty("runners/\(id)/self-update")
    }

    /// Update Now: the runner interrupts the owner's turns in flight, installs the waiting release and
    /// restarts; each interrupted turn continues once it is back. Refused for a runner offline, too old
    /// to honour it (no `self-update-now/v1`), or with nothing waiting.
    @discardableResult
    public func updateRunnerNow(_ id: String) async throws -> RunnerSelfUpdateNowResponse {
        try await post("runners/\(id)/self-update/now", body: RunnerUpdateNow.request)
    }

    /// Later: the runner ends its drain for the waiting release now and puts it off until `until`,
    /// capped at 09:00 tomorrow in `timeZone`. Refused for a runner offline, too old to honour it, or
    /// with nothing waiting.
    @discardableResult
    public func postponeRunnerSelfUpdate(_ id: String, until: Date,
                                         timeZone: TimeZone = .current) async throws -> RunnerSelfUpdatePostponeResponse {
        try await post("runners/\(id)/self-update/postpone", body: RunnerUpdateLater.request(until: until, timeZone: timeZone))
    }

    /// Check again (docs/claude-region-check-contract.md §7): the runner checks its Claude region at
    /// once, and the answer lands in `Runner.region` like any other check's. Refused while the runner
    /// is offline, and for one that does not check.
    @discardableResult
    public func requestRunnerRegionCheck(_ id: String) async throws -> ClaudeRegionCheckRequest {
        try await postEmpty("runners/\(id)/region-check")
    }

    // MARK: engine sign-in relay

    /// Sign an engine CLI back in on the runner's own machine, without a terminal on that box: the
    /// runner drives the CLI's sign-in and reports back what the user has to do. A runner runs one
    /// relay at a time, so all four calls read/write the same slot on that runner's row.
    public func runnerLoginState(_ id: String) async throws -> RunnerLoginState {
        try await get("runners/\(id)/login")
    }
    public func startRunnerLogin(_ id: String, engine: LoginEngine,
                                 account: String? = nil,
                                 accountName: String? = nil,
                                 region: String? = nil) async throws -> RunnerLoginState {
        try await post("runners/\(id)/login",
                       body: StartLoginRequest(engine: engine, account: account,
                                               accountName: accountName, region: region))
    }
    /// Hand the runner the authorization code the sign-in page gave the user (claude's paste-back
    /// flow). Useless without the PKCE verifier that never leaves the runner process.
    public func submitRunnerLoginCode(_ id: String, code: String) async throws -> RunnerLoginState {
        try await post("runners/\(id)/login/code", body: SubmitLoginCodeRequest(code: code))
    }
    public func cancelRunnerLogin(_ id: String) async throws -> RunnerLoginState {
        try await delete("runners/\(id)/login")
    }

    /// An added account comes off the machine, by the runner. Default (`account: "default"`) comes off
    /// Orbit's list alone, answered `done` at once with nothing sent to the machine, and is refused while
    /// the runner reports no other account of that engine.
    public func removeRunnerAccount(_ id: String, engine: LoginEngine,
                                    account: String) async throws -> RunnerAccountRemoveState {
        try await delete("runners/\(id)/accounts/\(engine.rawValue)/\(account)")
    }

    /// Sign the machine's own Default login out (docs/default-sign-out-design.md): the runner deletes the
    /// credential and nothing else. Answered `pending`, and the runner's word comes back in the list's
    /// `accountRemove`; a runner refuses while sessions run on Default unless `force` — the person
    /// confirmed after that refusal named them.
    public func signOutRunnerDefault(_ id: String, engine: LoginEngine,
                                     force: Bool = false) async throws -> RunnerAccountRemoveState {
        try await post("runners/\(id)/accounts/\(engine.rawValue)/default/sign-out",
                       body: SignOutDefaultRequest(force: force))
    }

    /// Make an added Claude Code account the Default: the runner swaps its login with ~/.claude after
    /// any turn in progress on either account ends (docs/claude-default-swap-contract.md).
    public func setDefaultRunnerAccount(_ id: String, engine: LoginEngine,
                                        account: String) async throws -> RunnerClaudeAccountSwapState {
        try await postEmpty("runners/\(id)/accounts/\(engine.rawValue)/\(account)/set-default")
    }

    /// Dismiss a failed Set as default banner on the runner's record
    /// (DELETE /runners/:id/accounts/:engine/:account/set-default).
    public func dismissSetDefaultFailure(_ id: String, engine: LoginEngine, account: String) async throws {
        try await deleteRaw("runners/\(id)/accounts/\(engine.rawValue)/\(account)/set-default")
    }

    /// Bring back the Default `removeRunnerAccount` took off Orbit's list: Orbit's own record, as the
    /// removal is, so it works with the runner offline.
    public func restoreRunnerDefault(_ id: String, engine: LoginEngine) async throws {
        try await postRaw("runners/\(id)/accounts/\(engine.rawValue)/default/restore", body: Optional<Empty>.none)
    }

    /// Dismiss this runner's update warning for `engine` until its next release: the server records the
    /// engine's current `update.latest` (`Runner.engineUpdateDismissals`), and the warning stays quiet
    /// while that is still the latest.
    public func dismissEngineUpdateWarning(_ id: String, engine: String) async throws {
        try await postRaw("runners/\(id)/engines/\(engine)/update-warning/dismiss", body: Optional<Empty>.none)
    }

    /// Fix with an agent: start a session on this runner's most recently used workspace about one warning.
    /// A 409 (`AGENT_FIX_BLOCKED`, `AGENT_FIX_RUNNING`, `AGENT_FIX_NO_WARNING`) throws with the server's
    /// `message` in its body, which `failureReason` reads out.
    public func fixRunnerAttention(_ id: String, kind: RunnerAttentionFixKind,
                                   body: RunnerAttentionFixRequest) async throws -> RunnerAttentionFixResult {
        try await post("runners/\(id)/attention/\(kind.rawValue)/fix", body: body)
    }

    /// Blocked accounts (`GET /account-health`): cool-downs and suspect accounts are not in it.
    public func accountHealth() async throws -> [AccountHealthBlock] {
        let answer: AccountHealthAnswer = try await get("account-health")
        return answer.blocks ?? []
    }

    /// Check again: the owner says the account is fixed. A 404 means it was already cleared, which is
    /// the state wanted, so it is not a failure.
    public func checkAccountAgain(_ id: String) async throws {
        do {
            try await postRaw("account-health/\(id)/check", body: Optional<Empty>.none)
        } catch APIError.http(let status, _) where status == 404 {
            return
        }
    }

    public func pauseRunnerAccount(_ id: String, engine: LoginEngine, account: String,
                                   durationMinutes: Int?) async throws {
        try await postRaw("runners/\(id)/accounts/\(engine.rawValue)/\(account)/pause",
                          body: AccountPauseRequest(durationMinutes: durationMinutes))
    }

    /// Rename one of the runner's accounts, Default included; answers with the account as the runner
    /// list now shows it.
    @discardableResult
    public func renameRunnerAccount(_ id: String, engine: LoginEngine, account: String,
                                    name: String) async throws -> RunnerEngineAccount {
        try await patch("runners/\(id)/accounts/\(engine.rawValue)/\(account)",
                        body: RenameRunnerAccountRequest(name: name))
    }

    // MARK: runner enrollment (Phase 4 — one-app device flow)

    /// Start a device enrollment (acts as the would-be runner; this endpoint needs no auth).
    public func deviceStart(_ req: DeviceStartRequest) async throws -> DeviceStartResponse {
        try await post("runner/device/start", body: req)
    }

    /// Poll for the enrollment result; `approved` carries the runner credential.
    public func devicePoll(deviceCode: String) async throws -> DevicePollResponse {
        try await post("runner/device/poll", body: ["deviceCode": deviceCode])
    }

    /// Approve a device enrollment as the signed-in user (JWT) — lets the app enroll its own
    /// host runner without a browser round-trip.
    public func approveDevice(userCode: String) async throws {
        _ = try await postRaw("runners/device/\(userCode)/approve", body: Optional<Empty>.none)
    }

    /// Deny it instead: nothing is added, and `orbit register` on that machine stops at its next poll.
    /// Deciding a request already decided the other way is refused (409 `DEVICE_ENROLLMENT_DECIDED`).
    public func denyDevice(userCode: String) async throws {
        _ = try await postRaw("runners/device/\(userCode)/deny", body: Optional<Empty>.none)
    }

    public func deviceEnrollment(userCode: String) async throws -> DeviceInfo {
        try await get("runners/device/\(userCode)")
    }

    /// Ask the runner that owns this workspace to rescue and clean its shared checkout.
    public func repoCleanup(workspaceId: String) async throws -> Agent {
        try await postEmpty("workspaces/\(workspaceId)/repo-cleanup")
    }

    // MARK: main checkout Git (docs/main-checkout-git-contract.md §10.4)

    /// The main checkout as its runner sees it now, with the patches of `diff` (repeated `diff=` per file,
    /// at most 20). `commit` answers those patches from that commit against its first parent instead of the
    /// working tree (the snapshot's "Not pushed" rows); the runner refuses a sha outside `upstream..HEAD`.
    public func mainCheckout(workspaceId: String, diff: [String] = [], commit: String? = nil) async throws -> MainCheckoutRead {
        var query = diff.prefix(20).map { URLQueryItem(name: "diff", value: $0) }
        if let commit, !commit.isEmpty { query.append(URLQueryItem(name: "commit", value: commit)) }
        return try await get("workspaces/\(workspaceId)/main-checkout", query: query)
    }

    /// Move, commit, push or rescue. Pending until the runner answers; the outcome is a line in the
    /// session named by `initiatedFromSessionId`.
    public func mainCheckoutAction(workspaceId: String, _ post: MainCheckoutActionPost) async throws -> MainCheckoutActionAnswer {
        try await self.post("workspaces/\(workspaceId)/main-checkout/actions", body: post)
    }

    /// Cancel an action its runner hasn't been handed yet (the waiting line's Cancel).
    public func cancelMainCheckoutAction(workspaceId: String, requestId: String) async throws -> MainCheckoutActionAnswer {
        try await postEmpty("workspaces/\(workspaceId)/main-checkout/actions/\(requestId)/cancel")
    }

    // MARK: turns / lifecycle (Phase 2)

    public func withdrawTurn(sessionID: String, turnId: String) async throws {
        _ = try await send(makeRequest("sessions/\(sessionID)/turns/\(turnId)", method: "DELETE",
                                       body: Optional<Empty>.none))
    }

    /// Send a message queued for the next turn into the one running now (the tray's Steer). It
    /// becomes the steer it would have been had it been sent that way; with no turn left to join, or
    /// an engine or runner that cannot take one, it stays queued and the refusal is
    /// `CURRENT_WORK_UNAVAILABLE` with its `reason`. Web parity: `steerQueuedTurn`.
    public func steerQueuedTurn(sessionID: String, turnId: String) async throws {
        _ = try await send(makeRequest("sessions/\(sessionID)/turns/\(turnId)/steer", method: "POST",
                                       body: Optional<Empty>.none))
    }

    public func resume(sessionID: String, _ req: ResumeRequest) async throws -> TurnAccepted {
        try await postCancellable("sessions/\(sessionID)/resume", body: req)
    }

    public func updateConfig(sessionID: String, _ req: ConfigUpdateRequest) async throws {
        _ = try await send(makeRequest("sessions/\(sessionID)/config", method: "PATCH", body: req))
    }

    /// Move a session on the built-in Codex or Claude engine to another of its runner's accounts —
    /// `default` or a slot id, which pins it there — or back onto `automatic`. Spawn-only, like a
    /// provider: a live session's engine re-spawns on the new account once no turn is in flight, and
    /// an ended one takes it on its next resume.
    public func switchAccount(sessionID: String, account: String) async throws {
        _ = try await send(makeRequest("sessions/\(sessionID)/account", method: "PATCH",
                                       body: SessionAccountRequest(account: account)))
    }

    // MARK: worktree

    public func diff(sessionID: String) async throws -> SessionDiff {
        try await get("sessions/\(sessionID)/diff")
    }

    public func refreshDiff(sessionID: String) async throws {
        _ = try await postRaw("sessions/\(sessionID)/diff/refresh", body: Optional<Empty>.none)
    }

    public func commit(sessionID: String) async throws {
        _ = try await postRaw("sessions/\(sessionID)/commit", body: Optional<Empty>.none)
    }

    public func merge(sessionID: String, targetBranch: String?, recoveryAction: String? = nil, previewId: String? = nil) async throws {
        _ = try await postRaw("sessions/\(sessionID)/merge", body: MergeRequest(targetBranch: targetBranch, recoveryAction: recoveryAction, previewId: previewId))
    }

    /// Adopt the worktree's actual HEAD branch (after an in-worktree `git checkout -b`) as the
    /// session's tracked branch, so Merge/diff act on the real work instead of a stale "In main".
    public func adoptBranch(sessionID: String) async throws {
        _ = try await postRaw("sessions/\(sessionID)/adopt-branch", body: Optional<Empty>.none)
    }

    /// Close a failed merge's strip: the server clears the stored conflict or error, so every client's
    /// bar shows Merge (or "In main") again. Nothing in git changes.
    public func dismissMergeFailure(sessionID: String) async throws {
        _ = try await postRaw("sessions/\(sessionID)/merge-failure/dismiss", body: Optional<Empty>.none)
    }

    // MARK: link previews

    /// The cards for every Orbit link a conversation shows, in one request
    /// (`POST /api/link-previews`, at most `linkPreviewMaxRefs` refs). Ids may be either spelling;
    /// the answer spells them as public ids. What the caller cannot be shown — another account's
    /// object, a deleted one, an id that names nothing — comes back `unavailable`, which is the same
    /// answer for all three, so nothing here can be used to probe for objects that are not yours.
    ///
    /// `OrbitLinkPreviewStore` is what a conversation actually calls: it batches, caches by object,
    /// and holds one flight per object.
    public func linkPreviews(_ refs: [LinkPreviewRef]) async throws -> [LinkPreview] {
        let response: LinkPreviewsResponse = try await post("link-previews",
                                                            body: LinkPreviewsRequest(refs: refs))
        return response.previews
    }

    // MARK: attachments

    @discardableResult
    public func uploadAttachment(sessionID: String?, filename: String, mimeType: String,
                                 data: Data) async throws -> String {
        let boundary = "orbit.\(UUID().uuidString)"
        let query = sessionID.map { [URLQueryItem(name: "sessionId", value: $0)] } ?? []
        var req = try makeRequest("attachments", method: "POST", query: query, body: Optional<Empty>.none)
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        req.httpBody = Multipart.body(boundary: boundary, fieldName: "file",
                                      filename: filename, mimeType: mimeType, fileData: data)
        let respData = try await send(req)
        return try decoder.decode(AttachmentRef.self, from: respData).id
    }

    /// Upload one of a task's inputs (`POST /attachments?taskId=`): a blob that belongs to the work
    /// rather than to a conversation, copied into every run of it. The server refuses a blob named
    /// for both, so this never sends a session.
    @discardableResult
    public func uploadTaskInput(taskID: String, filename: String, mimeType: String, data: Data) async throws -> String {
        let boundary = "orbit.\(UUID().uuidString)"
        var req = try makeRequest("attachments", method: "POST", query: [URLQueryItem(name: "taskId", value: taskID)],
                                  body: Optional<Empty>.none)
        req.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")
        req.httpBody = Multipart.body(boundary: boundary, fieldName: "file",
                                      filename: filename, mimeType: mimeType, fileData: data)
        let respData = try await send(req)
        return try decoder.decode(AttachmentRef.self, from: respData).id
    }

    /// `DELETE /attachments/:id` — removing a task input. Runs already started keep their copy.
    public func deleteAttachment(_ id: String) async throws { try await deleteRaw("attachments/\(id)") }

    /// The folder bundle a link to `id` opens (`GET /attachments/:id/folder`), or nil when the id
    /// is one file. Owner-only: another account's id (or an unknown one) is a 404, which the caller
    /// treats as "not a folder" — the link stays a chip, as on web.
    public func attachmentFolder(_ id: String) async throws -> AttachmentFolder? {
        let data = try await send(makeRequest("attachments/\(id)/folder", method: "GET", body: Optional<Empty>.none))
        return try decoder.decode(AttachmentFolderResponse.self, from: data).folder
    }

    /// Fetch an attachment's raw bytes (GET /attachments/:id). Bearer-guarded, so an `<img src>`
    /// can't carry the token — the transcript fetches the blob and decodes it client-side.
    public func downloadAttachment(_ id: String) async throws -> Data {
        try await send(makeRequest("attachments/\(id)", method: "GET", body: Optional<Empty>.none))
    }

    /// Fetch an attachment's bytes along with `Content-Type` and `Content-Disposition` filename headers
    /// in a single request (mirrors web `fetchAttachment`).
    public func downloadAttachmentWithMetadata(_ id: String) async throws -> FetchedAttachment {
        let (data, response) = try await sendResponse(
            makeRequest("attachments/\(id)", method: "GET", body: Optional<Empty>.none)
        )
        return FetchedAttachment(data: data, response: response)
    }

    /// Fetch the bytes of a file a session's transcript named by its path — a reply that linked the
    /// file it just wrote (`![](/root/.orbit/worktrees/<session>/docs/mocks/x.png)`), which no client
    /// can read for itself. The control plane asks the session's runner to upload the file and hands
    /// the bytes back (GET /sessions/:id/artifacts); the runner reads only the session's own
    /// directories, so a path anywhere else answers 404, as does a checkout that has since been GC'd.
    public func sessionArtifact(sessionID: String, path: String) async throws -> Data {
        let query = [URLQueryItem(name: "path", value: path)]
        return try await send(makeRequest("sessions/\(sessionID)/artifacts", method: "GET",
                                          query: query, body: Optional<Empty>.none))
    }

    /// Read the current worktree file, independently of transcript attachments or their caches.
    /// The server confines the relative path to this session's worktree and bounds the runner read.
    public func sessionWorktreeFile(sessionID: String, path: String) async throws -> Data {
        var request = try makeRequest("sessions/\(sessionID)/worktree-file", method: "GET",
                                      query: [URLQueryItem(name: "path", value: path)],
                                      body: Optional<Empty>.none)
        request.cachePolicy = .reloadIgnoringLocalCacheData
        request.setValue("no-cache", forHTTPHeaderField: "Cache-Control")
        request.timeoutInterval = 45
        return try await send(request, cancellationAware: true)
    }

    // MARK: - scheduled tasks (docs/scheduled-tasks-design.md §9.1)

    /// The account's schedules, each with its last run. `state` is a comma list (`ACTIVE,PAUSED,HELD`).
    public func schedules(state: String? = nil, workspaceID: String? = nil) async throws -> [ScheduleView] {
        try await scheduleList(state: state, workspaceID: workspaceID).schedules
    }

    /// The list with the runs of the page's window (W2), when the server sends them.
    public func scheduleList(state: String? = nil, workspaceID: String? = nil,
                             scope: WorkScope = .mine) async throws -> ScheduleListResponse {
        var query: [URLQueryItem] = []
        if let state { query.append(URLQueryItem(name: "state", value: state)) }
        if let workspaceID { query.append(URLQueryItem(name: "workspaceId", value: workspaceID)) }
        if scope == .team { query.append(Self.teamScope) }
        return try await get("schedules", query: query)
    }

    /// The inspector: the schedule, its last runs, findings, this month's use, history and pending cards.
    public func schedule(_ id: String) async throws -> ScheduleDetailResponse {
        try await get("schedules/\(id)")
    }

    /// `GET /conditions/:id`: a condition's state, newest samples and events (docs/condition-triggers-design.md §8).
    public func condition(_ id: String) async throws -> ConditionView {
        try await get("conditions/\(id)")
    }

    public func scheduleRuns(_ id: String, limit: Int = 20) async throws -> [ScheduleRunView] {
        let list: ScheduleRunsResponse = try await get("schedules/\(id)/runs",
                                                       query: [URLQueryItem(name: "limit", value: String(limit))])
        return list.runs
    }

    public func pauseSchedule(_ id: String) async throws -> ScheduleControlAnswer {
        try await postEmpty("schedules/\(id)/pause")
    }

    public func resumeSchedule(_ id: String) async throws -> ScheduleControlAnswer {
        try await postEmpty("schedules/\(id)/resume")
    }

    /// Run now: one run outside the rule, counted against the week like any other.
    public func runScheduleNow(_ id: String) async throws -> ScheduleRunAnswer {
        try await postEmpty("schedules/\(id)/run")
    }

    /// Undo one revision: the change line's and the history's Undo.
    public func undoSchedule(_ id: String, revision: Int) async throws -> ScheduleUpdateAnswer {
        try await post("schedules/\(id)/undo", body: ScheduleUndoBody(revision: revision))
    }

    /// Rename (§8.4): the title alone, applied at once. It answers as Undo does.
    public func renameSchedule(_ id: String, title: String) async throws -> ScheduleUpdateAnswer {
        try await post("schedules/\(id)/rename", body: ScheduleRenameBody(title: title))
    }

    public func deleteSchedule(_ id: String) async throws -> ScheduleControlAnswer {
        try await delete("schedules/\(id)")
    }

    public func stopScheduleRun(_ runID: String) async throws -> ScheduleRunAnswer {
        try await postEmpty("schedule-runs/\(runID)/stop")
    }

    /// The cards waiting on the owner (`state=PENDING`), across conversations.
    public func scheduleRequests(state: String = "PENDING") async throws -> [ScheduleCard] {
        let list: ScheduleRequestsResponse = try await get("schedule-requests",
                                                           query: [URLQueryItem(name: "state", value: state)])
        return list.requests
    }

    public func scheduleRequest(_ id: String) async throws -> ScheduleCard {
        try await get("schedule-requests/\(id)")
    }

    /// Allow a card. A create card that names no zone sends `timezone` (the device's IANA zone). A card the
    /// server withdrew instead (409 SCHEDULE_REQUEST_STALE) comes back as `.stale`: shown, never retried.
    public func allowScheduleRequest(_ id: String, timezone: String?) async throws -> ScheduleDecisionOutcome {
        try await decideScheduleRequest("schedule-requests/\(id)/allow", body: ScheduleAllowBody(timezone: timezone))
    }

    public func declineScheduleRequest(_ id: String) async throws -> ScheduleDecisionOutcome {
        try await decideScheduleRequest("schedule-requests/\(id)/decline", body: ScheduleAllowBody(timezone: nil))
    }

    private func decideScheduleRequest(_ path: String, body: ScheduleAllowBody) async throws -> ScheduleDecisionOutcome {
        do {
            let answer: ScheduleDecisionAnswer = try await post(path, body: body)
            return .decided(answer.card)
        } catch let APIError.http(status, text) where status == 409 {
            if let text, let data = text.data(using: .utf8),
               let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any],
               object["code"] as? String == "SCHEDULE_REQUEST_STALE" {
                return .stale(message: object["message"] as? String ?? "")
            }
            throw APIError.http(status: status, body: text)
        }
    }

    /// The draft panel's cards: the account's PENDING create cards.
    public func scheduleDrafts() async throws -> [ScheduleCard] {
        let list: ScheduleDraftsResponse = try await get("schedules/drafts")
        return list.drafts
    }

    /// The quick-add line: opens an ordinary session in `workspaceID` with the sentence; its agent drafts the card.
    public func createScheduleDraft(workspaceID: String, text: String) async throws -> ScheduleDraftAnswer {
        try await post("schedules/drafts", body: ScheduleDraftBody(workspaceId: workspaceID, text: text))
    }

    /// The cards a conversation asked and the changes it made, drawn in it.
    public func sessionScheduleCards(sessionID: String) async throws -> SessionScheduleCardsResponse {
        try await get("sessions/\(sessionID)/schedule-cards")
    }

    /// Change… (§8.2): the schedule's open change conversation, or the opening a new one would start with.
    public func scheduleChangeConversation(_ id: String) async throws -> ScheduleChangeConversationResponse {
        try await get("schedules/\(id)/change")
    }

    /// The person's first words: opens the change conversation, or says them in the one another device opened.
    public func openScheduleChange(_ id: String, text: String,
                                   picks: ScheduleChangeBody.Picks = .init()) async throws -> ScheduleChangeAnswer {
        try await post("schedules/\(id)/change", body: ScheduleChangeBody(text: text, picks: picks))
    }

    /// The Scheduled page's chat (docs/scheduled-chat-design.md §3, §4.1): the account's open one, and Orbit's opening
    /// for a new one, its next run worded for this device's zone. Writes nothing.
    public func scheduledChat(timezone: String) async throws -> SchedulePageChatResponse {
        try await get("schedules/chat", query: [URLQueryItem(name: "timezone", value: timezone)])
    }

    /// The person's first words open the page chat in `workspaceID` (or are said in its open one).
    public func openScheduledChat(workspaceID: String, text: String) async throws -> SchedulePageChatOpenAnswer {
        try await post("schedules/chat", body: SchedulePageChatOpenRequest(workspaceId: workspaceID, text: text))
    }

    // MARK: - request plumbing

    /// How far a NAMED run request is resent when no answer comes back, and how long it waits.
    ///
    /// The case this exists for is the one no caller can see: the POST is delivered, the server
    /// commits the run, and the ANSWER is lost. Without a resend the press fails on screen while
    /// its run is already going, and the next press — a new name — starts a second one. With one,
    /// the resend carries the SAME name and the server answers it from the first delivery's
    /// receipt.
    ///
    /// Applied to `executeTask` and nowhere else. What licenses it is the `triggerId`: an unnamed
    /// POST resent is a duplicate write, which is why `send` itself has no retry of its own beyond
    /// the 401 refresh. Small and fixed, because this is for a dropped connection, not an outage.
    private static let runRequestResendAttempts = 4
    private static let runRequestResendBaseDelayNanos: UInt64 = 250_000_000

    /// The control plane's name for "somebody is answering this exact request right now" — the
    /// first delivery still holds the lease. The one HTTP answer at this door that is NOT a result:
    /// the request was not evaluated again and nothing was changed, and asking with the SAME
    /// triggerId reads back the first delivery's answer. It is exactly the window a resend lands
    /// in, so stopping here would report a failure for a run that is starting.
    ///
    /// Matched on the server's own `code`, never on the bare 409: the same door answers 409 for
    /// `TASK_RUN_REQUEST_MISMATCH`, which asking again can only repeat.
    private static let taskRunRequestInProgress = "TASK_RUN_REQUEST_IN_PROGRESS"

    /// Whether this answer means the request is still being answered rather than settled.
    private static func isRunRequestInProgress(_ error: APIError) -> Bool {
        guard case .http(let status, let body) = error, status == 409, let body,
              let data = body.data(using: .utf8),
              let object = try? JSONSerialization.jsonObject(with: data) as? [String: Any]
        else { return false }
        return object["code"] as? String == taskRunRequestInProgress
    }

    // MARK: Drive (docs/drive-technical-design.md §4.1, apiserver drive/drive.controller.ts)

    /// Every page of a folder (the root when `parentID` is nil): a folder is read whole, a thousand names a page.
    public func driveFolder(_ parentID: String?) async throws -> DriveListing {
        var cursor: String?
        var listing: DriveListing?
        repeat {
            var query = [URLQueryItem(name: "limit", value: "1000")]
            if let parentID { query.append(URLQueryItem(name: "parentId", value: parentID)) }
            if let cursor { query.append(URLQueryItem(name: "cursor", value: cursor)) }
            let page: DriveListing = try await get("drive/entries", query: query)
            listing = listing.map { DriveListing(folder: page.folder, entries: $0.entries + page.entries,
                                                     nextCursor: page.nextCursor) } ?? page
            cursor = page.nextCursor
        } while cursor != nil
        return listing!
    }

    /// Live entries anywhere in the drive whose name contains `q`, each with its folder (the first page, by name).
    public func driveSearch(_ q: String) async throws -> DriveSearchResult {
        try await getCancellable("drive/search", query: [URLQueryItem(name: "q", value: q),
                                                             URLQueryItem(name: "limit", value: "100")])
    }

    /// One entry, with its `path`.
    public func driveEntry(_ id: String) async throws -> DriveEntry { try await get("drive/entries/\(id)") }

    public func driveVersions(_ fileID: String) async throws -> DriveVersions {
        try await get("drive/entries/\(fileID)/versions")
    }

    /// A new folder; a name already taken gets a suffix.
    public func driveCreateFolder(parentID: String?, name: String) async throws -> DriveEntry {
        try await post("drive/folders", body: DriveFolderBody(parentId: parentID, name: name))
    }

    /// Rename; a taken name is refused, never overwritten.
    public func driveRename(_ id: String, to name: String) async throws -> DriveEntry {
        try await patch("drive/entries/\(id)", body: DriveEntryPatch(name: name, parentId: nil))
    }

    public func driveMove(_ id: String, to parentID: String) async throws -> DriveEntry {
        try await patch("drive/entries/\(id)", body: DriveEntryPatch(name: nil, parentId: parentID))
    }

    /// Move to Trash; answers the group, which Undo restores.
    public func driveMoveToTrash(_ id: String) async throws -> DriveTrashed {
        try await delete("drive/entries/\(id)")
    }

    /// Every group in Trash, newest first.
    public func driveTrash() async throws -> [DriveTrashGroup] {
        var cursor: String?
        var groups: [DriveTrashGroup] = []
        repeat {
            var query = [URLQueryItem(name: "limit", value: "200")]
            if let cursor { query.append(URLQueryItem(name: "cursor", value: cursor)) }
            let page: DriveTrashPage = try await get("drive/trash", query: query)
            groups += page.groups
            cursor = page.nextCursor
        } while cursor != nil
        return groups
    }

    @discardableResult
    public func driveRestoreGroup(_ groupID: String) async throws -> DriveRestored {
        try await postEmpty("drive/trash/groups/\(groupID)/restore")
    }

    /// One item of a group back, and what hangs under it, leaving the rest in Trash (rule 3).
    @discardableResult
    public func driveRestoreItem(groupID: String, entryID: String) async throws -> DriveRestored {
        try await postEmpty("drive/trash/groups/\(groupID)/items/\(entryID)/restore")
    }

    /// Delete a group for good.
    public func driveDeleteGroup(_ groupID: String) async throws {
        try await deleteRaw("drive/trash/groups/\(groupID)")
    }

    public func driveEmptyTrash() async throws { try await deleteRaw("drive/trash") }

    /// A replaced version back as the file's current one, or as a copy beside it.
    public func driveRestoreVersion(_ versionID: String, asCopy: Bool) async throws -> DriveEntry {
        try await post("drive/versions/\(versionID)/restore", body: ["as": asCopy ? "COPY" : "CURRENT"])
    }

    /// The secret scan before sharing (§9): warns, never blocks.
    public func driveShareCheck(_ fileID: String) async throws -> DriveShareCheck {
        try await postEmpty("drive/entries/\(fileID)/share-check")
    }

    /// Share the file's current version, or move its link there. Only the owner's login reaches it.
    public func driveShare(_ fileID: String) async throws -> DriveShareAnswer {
        try await post("share-links", body: ["kind": "DRIVE_FILE", "driveEntryId": fileID])
    }

    /// The drive files' links that have not ended, asked for by name.
    public func driveShareLinks() async throws -> [DriveShareLink] {
        let list: DriveShareLinkList = try await get("share-links", query: [URLQueryItem(name: "kind", value: "DRIVE_FILE")])
        return list.links.filter { $0.kind == "DRIVE_FILE" && $0.state != "ENDED" }
    }

    public func driveStopSharing(_ linkID: String) async throws { try await deleteRaw("share-links/\(linkID)") }

    /// The drive's share of the account and the rest (Storage).
    public func driveUsage() async throws -> DriveUsage { try await get("drive/usage") }

    /// What the account keeps besides, by project, task and week (Storage's other lists).
    public func storageUsage() async throws -> StorageUsage { try await get("attachments/usage") }

    /// Agents' directory syncs: running ones and those ended in the last day.
    public func driveSyncs() async throws -> [DriveSync] {
        let list: DriveSyncList = try await get("drive/syncs")
        return list.syncs
    }

    /// One agent's sync, whatever its age: the conversation's card for the call that started it.
    public func driveSync(_ id: String) async throws -> DriveSync {
        try await get("drive/syncs/\(id)")
    }

    /// Resolve a live Drive path (such as `/6682.mov`) to its entry.
    public func driveResolve(_ path: String) async throws -> DriveEntry {
        try await get("drive/resolve", query: [URLQueryItem(name: "path", value: path)])
    }

    /// The first `maxBytes` of a file (or one version) for a preview, or all of it when nil. Never a download.
    public func driveContent(_ id: String, version: Bool = false, maxBytes: Int? = nil) async throws -> Data {
        var req = try makeRequest("drive/\(version ? "versions" : "entries")/\(id)/content", method: "GET",
                                  body: Optional<Empty>.none)
        if let maxBytes { req.setValue("bytes=0-\(maxBytes - 1)", forHTTPHeaderField: "Range") }
        return try await send(req)
    }

    /// A short-lived URL that downloads the current version (or `versionID`) with no login header, so a download
    /// streams to disk however large the file is (D12).
    public func driveDownloadURL(_ fileID: String, versionID: String? = nil) async throws -> URL {
        let link: DriveDownloadLink = try await post("drive/entries/\(fileID)/download-link",
                                                         body: DriveDownloadBody(versionId: versionID))
        let base = baseURL.absoluteString.hasSuffix("/") ? String(baseURL.absoluteString.dropLast()) : baseURL.absoluteString
        guard let url = URL(string: base + (link.path.hasPrefix("/") ? link.path : "/" + link.path)) else {
            throw URLError(.badURL)
        }
        return url
    }

    /// A video's play URL: six hours, sent with the video's own type and answered in ranges, so AVPlayer streams it
    /// with no login header and seeks without reading it whole (board drive-video-player 02).
    public func drivePlayURL(_ fileID: String) async throws -> URL {
        let link: DriveDownloadLink = try await post("drive/entries/\(fileID)/download-link",
                                                     body: DriveDownloadBody(versionId: nil, play: true))
        let base = baseURL.absoluteString.hasSuffix("/") ? String(baseURL.absoluteString.dropLast()) : baseURL.absoluteString
        guard let url = URL(string: base + (link.path.hasPrefix("/") ? link.path : "/" + link.path)) else {
            throw URLError(.badURL)
        }
        return url
    }

    // Resumable uploads: open, send chunks of at most `chunkSize`, complete.

    public func driveOpenUpload(parentID: String?, name: String, size: Int, relativePath: String?,
                                    dropRootID: String?) async throws -> DriveUploadOpened {
        try await post("drive/uploads", body: DriveUploadBody(parentId: parentID, name: name, size: size,
                                                                       relativePath: relativePath, dropRootId: dropRootID))
    }

    public func driveUploadStatus(_ uploadID: String) async throws -> DriveUploadStatus {
        try await get("drive/uploads/\(uploadID)")
    }

    /// One chunk as the raw body, with its sha256; sent again, it replaces.
    public func drivePutChunk(uploadID: String, index: Int, bytes: Data, sha256: String) async throws {
        var req = try makeRequest("drive/uploads/\(uploadID)/chunks/\(index)", method: "PUT", body: Optional<Empty>.none)
        req.setValue("application/octet-stream", forHTTPHeaderField: "Content-Type")
        req.setValue(sha256, forHTTPHeaderField: "X-Orbit-Chunk-Sha256")
        req.httpBody = bytes
        _ = try await send(req, cancellationAware: true)
    }

    /// Create the file; sent again after it applied, it answers the same file.
    public func driveCompleteUpload(_ uploadID: String) async throws -> DriveEntry {
        try await postEmpty("drive/uploads/\(uploadID)/complete")
    }

    public func driveAbandonUpload(_ uploadID: String) async throws { try await deleteRaw("drive/uploads/\(uploadID)") }

    private struct DriveFolderBody: Encodable { let parentId: String?; let name: String }
    private struct DriveEntryPatch: Encodable { let name: String?; let parentId: String? }
    private struct DriveDownloadBody: Encodable {
        let versionId: String?
        var play: Bool? = nil
    }
    private struct DriveUploadBody: Encodable {
        let parentId: String?
        let name: String
        let size: Int
        let relativePath: String?
        let dropRootId: String?
    }

    private struct Empty: Codable {}
    private struct RunnerReleaseManifest: Decodable { let version: String? }

    private func get<T: Decodable>(_ path: String, query: [URLQueryItem] = [],
                                   timeout: TimeInterval? = nil) async throws -> T {
        let data = try await send(makeRequest(path, method: "GET", query: query,
                                              body: Optional<Empty>.none, timeout: timeout))
        return try decoder.decode(T.self, from: data)
    }

    /// Page/search requests are owned by SwiftUI `.task(id:)`; when the query key changes, their
    /// obsolete HTTP work must leave the server queue too. Other API methods retain the established
    /// callback transport (notably shared token refreshes, whose work outlives one waiting caller).
    private func getCancellable<T: Decodable>(_ path: String,
                                               query: [URLQueryItem] = []) async throws -> T {
        let request = try makeRequest(path, method: "GET", query: query,
                                      body: Optional<Empty>.none)
        let data = try await send(request, cancellationAware: true)
        return try decoder.decode(T.self, from: data)
    }

    private func post<T: Decodable, B: Encodable>(_ path: String, body: B) async throws -> T {
        let data = try await send(makeRequest(path, method: "POST", body: body))
        return try decoder.decode(T.self, from: data)
    }

    /// A message's send: a composer that waited out its answer (`UserBubble.answerTimeout`) ends the
    /// request rather than leaving it open, so a cancelled caller takes the HTTP work with it (web
    /// parity: `answerDeadline` aborts the fetch). The server is idempotent on the request's
    /// `clientTurnId`, so a request that did arrive before it was ended is answered again by Retry.
    private func postCancellable<T: Decodable, B: Encodable>(_ path: String, body: B) async throws -> T {
        let data = try await send(makeRequest(path, method: "POST", body: body), cancellationAware: true)
        return try decoder.decode(T.self, from: data)
    }

    @discardableResult
    private func postRaw<B: Encodable>(_ path: String, body: B?) async throws -> Data {
        try await send(makeRequest(path, method: "POST", body: body))
    }

    private func patchRaw<B: Encodable>(_ path: String, body: B) async throws -> Data {
        try await send(makeRequest(path, method: "PATCH", body: body))
    }

    private func patch<T: Decodable, B: Encodable>(_ path: String, body: B) async throws -> T {
        let data = try await send(makeRequest(path, method: "PATCH", body: body))
        return try decoder.decode(T.self, from: data)
    }

    private func put<T: Decodable, B: Encodable>(_ path: String, body: B) async throws -> T {
        let data = try await send(makeRequest(path, method: "PUT", body: body))
        return try decoder.decode(T.self, from: data)
    }

    private func deleteRaw(_ path: String) async throws {
        _ = try await send(makeRequest(path, method: "DELETE", body: Optional<Empty>.none))
    }

    /// DELETE with a decoded response (e.g. cancelling a sign-in, which answers with the cleared state).
    private func delete<T: Decodable>(_ path: String, query: [URLQueryItem] = []) async throws -> T {
        let data = try await send(makeRequest(path, method: "DELETE", query: query, body: Optional<Empty>.none))
        return try decoder.decode(T.self, from: data)
    }

    /// POST with no request body but a decoded response (e.g. rotate-token).
    private func postEmpty<T: Decodable>(_ path: String) async throws -> T {
        let data = try await send(makeRequest(path, method: "POST", body: Optional<Empty>.none))
        return try decoder.decode(T.self, from: data)
    }

    /// `timeout` overrides the session's default request timeout (60s) for this request alone.
    /// A caller passes one only for a read whose failure has a fast answer: the transcript pages
    /// that gate a first paint or a reconnect's catch-up retry on a fresh connection 300ms later,
    /// so waiting out a dead socket's full default buys nothing (the seed loop's own retry rule).
    private func makeRequest<B: Encodable>(_ path: String, method: String,
                                           query: [URLQueryItem] = [], body: B?,
                                           timeout: TimeInterval? = nil) throws -> URLRequest {
        var comps = URLComponents(url: baseURL.appendingPathComponent("api/\(path)"), resolvingAgainstBaseURL: false)!
        if !query.isEmpty { comps.queryItems = query }
        var req = URLRequest(url: comps.url!)
        req.httpMethod = method
        if let timeout { req.timeoutInterval = timeout }
        req.setValue(Self.clientHeader, forHTTPHeaderField: "X-Orbit-Client")
        req.setValue(UiLanguageCache.resolved(for: baseURL).rawValue, forHTTPHeaderField: "X-Orbit-Locale")
        if let device = Self.deviceHeader { req.setValue(device, forHTTPHeaderField: "X-Orbit-Device") }
        if let account { req.setValue(account, forHTTPHeaderField: Self.accountHeader) }
        if let body {
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
            req.httpBody = try encoder.encode(body)
        }
        return req
    }

    private func send(_ original: URLRequest, cancellationAware: Bool = false) async throws -> Data {
        try await sendResponse(original, cancellationAware: cancellationAware).data
    }

    /// `send`, keeping the response for its headers. A 304 is an answer only to a request that asked
    /// `If-None-Match` itself; anywhere else it stays the error it always was.
    private func sendResponse(_ original: URLRequest,
                              cancellationAware: Bool = false) async throws -> (data: Data, response: HTTPURLResponse) {
        var req = original
        if req.value(forHTTPHeaderField: "Authorization") == nil,
           let token = await tokenStore.tokenAsync(for: baseURL) {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
        }
        var didRefresh = false
        while true {
            let (data, response) = try await rawResponse(req, cancellationAware: cancellationAware)
            let status = response.statusCode
            // A 401 about to be retried after a refresh is not reported; its retry's answer is.
            if status != 401 || didRefresh {
                UsageAnalytics.apiCall(method: req.httpMethod ?? "GET", url: req.url, status: status)
            }
            switch status {
            case 200..<300:
                return (data, response)
            case 304 where req.value(forHTTPHeaderField: "If-None-Match") != nil:
                return (data, response)
            case 401:
                // Try one single-flight refresh, then retry the request with the fresh token.
                // `.unauthorized` (→ re-login) surfaces only if that refresh also fails.
                if !didRefresh {
                    let refresher = await SessionRefresherRegistry.shared.refresher(
                        baseURL: baseURL, tokenStore: tokenStore, session: session)
                    if await refresher.refresh() {
                        didRefresh = true
                        if let token = await tokenStore.tokenAsync(for: baseURL) {
                            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
                        }
                        continue
                    }
                }
                throw APIError.unauthorized
            default:
                throw APIError.http(status: status, body: String(data: data, encoding: .utf8))
            }
        }
    }

    /// Execute a request and hand back the raw body + HTTP status; status interpretation (including
    /// the 401 refresh-retry) lives in `send`. Page/search calls opt into URLSession's async
    /// cancellation propagation; established non-page calls keep their callback semantics.
    private func rawSend(_ req: URLRequest, cancellationAware: Bool) async throws -> (Data, Int) {
        let (data, response) = try await rawResponse(req, cancellationAware: cancellationAware)
        return (data, response.statusCode)
    }

    private func rawResponse(_ req: URLRequest, cancellationAware: Bool) async throws -> (Data, HTTPURLResponse) {
        if cancellationAware {
            let (data, response) = try await session.data(for: req)
            guard let http = response as? HTTPURLResponse else { throw APIError.invalidResponse }
            return (data, http)
        }
        return try await withCheckedThrowingContinuation {
            (cont: CheckedContinuation<(Data, HTTPURLResponse), Error>) in
            let task = session.dataTask(with: req) { data, response, error in
                if let error { cont.resume(throwing: error); return }
                guard let http = response as? HTTPURLResponse, let data else {
                    cont.resume(throwing: APIError.invalidResponse); return
                }
                cont.resume(returning: (data, http))
            }
            task.resume()
        }
    }
}
