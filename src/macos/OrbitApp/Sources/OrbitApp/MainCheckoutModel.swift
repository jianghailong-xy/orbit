import Foundation
import Observation
import OrbitKit

/// One console's view of its workspace's main checkout (docs/main-checkout-git-contract.md): the read
/// behind the review sheet, its file selection and patches, and the four actions. Owned by
/// `ConsoleModel` (`console.mainCheckout`); the card, the bar, the result lines and the sheet draw
/// from it. Every word and rule they show is in OrbitKit's `MainCheckoutCopy`.
@MainActor
@Observable
final class MainCheckoutModel {
    private let sessionID: String
    private let api: APIClient

    /// The sheet is open for this workspace.
    var reviewWorkspaceID: String?
    private(set) var read: MainCheckoutRead?
    private(set) var loading = false
    private(set) var loadError: String?
    var selection = MainCheckoutSelection(files: [])
    /// The file whose diff the sheet shows.
    var focusedPath: String?
    private(set) var diffs: [String: MainCheckoutFileDiff] = [:]
    private(set) var diffLoading: Set<String> = []
    /// Whether the runner lists the snapshot's commits (nil until a bar read asks). A › on the bar needs it.
    private(set) var commitsListed: Bool?
    /// One commit's patches, by `commitPatchKey(sha:path:)` — read with `commit=<sha>`, never from the working tree.
    private(set) var commitDiffs: [String: MainCheckoutFileDiff] = [:]
    private(set) var commitDiffLoading: Set<String> = []
    /// An action is on its way to the server.
    private(set) var sending = false
    /// Cards the person answered Leave as is (by row id). Held for this console's life.
    var dismissedCards: Set<String> = []
    /// Requests this device sent and their answer, so a waiting line's Cancel knows its workspace.
    private(set) var sentWorkspace: [String: String] = [:]
    /// Toasts go to the app's host. Wired by `ConsoleModel`.
    @ObservationIgnored var onOutcome: (ToastRequest) -> Void = { _ in }
    /// The toasts' words follow the account's UI language, as the console's do.
    private var l10n: OrbitL10n { OrbitL10n(UiLanguageCache.resolved(for: api.baseURL)) }

    init(sessionID: String, api: APIClient) {
        self.sessionID = sessionID
        self.api = api
    }

    /// Open the review sheet on a fresh read: every file chosen, the first one's diff showing.
    func openReview(workspaceID: String) {
        reviewWorkspaceID = workspaceID
        Task { await load(workspaceID: workspaceID) }
    }

    func load(workspaceID: String) async {
        loading = true
        loadError = nil
        defer { loading = false }
        do {
            let next = try await api.mainCheckout(workspaceId: workspaceID)
            read = next
            selection = MainCheckoutSelection(files: next.snapshot.files)
            diffs = [:]
            focusedPath = next.snapshot.files.first?.path
            if let first = focusedPath { await loadDiff(workspaceID: workspaceID, path: first) }
        } catch {
            loadError = APIClient.failureReason(error)
        }
    }

    /// Read the snapshot once to learn whether the runner lists its commits, for the bar's ›. A runner
    /// that reports none (an older one) keeps today's bar.
    func learnCommitsListed(workspaceID: String) async {
        guard commitsListed == nil else { return }
        guard let view = try? await api.mainCheckout(workspaceId: workspaceID) else { return }
        commitsListed = view.snapshot.commits != nil
    }

    /// One commit's patch, as the runner answers `?commit=<sha>&diff=<path>`.
    func loadCommitDiff(workspaceID: String, sha: String, path: String) async {
        let key = Self.commitPatchKey(sha: sha, path: path)
        guard commitDiffs[key] == nil, !commitDiffLoading.contains(key) else { return }
        commitDiffLoading.insert(key)
        defer { commitDiffLoading.remove(key) }
        if let answer = try? await api.mainCheckout(workspaceId: workspaceID, diff: [path], commit: sha),
           let diff = answer.diffs?.first(where: { $0.path == path }) {
            commitDiffs[key] = diff
        }
    }

    func commitDiff(sha: String, path: String) -> MainCheckoutFileDiff? {
        commitDiffs[Self.commitPatchKey(sha: sha, path: path)]
    }

    func isLoadingCommitDiff(sha: String, path: String) -> Bool {
        commitDiffLoading.contains(Self.commitPatchKey(sha: sha, path: path))
    }

    private static func commitPatchKey(sha: String, path: String) -> String { "\(sha)\u{1F}\(path)" }

    func loadDiff(workspaceID: String, path: String) async {
        guard diffs[path] == nil, !diffLoading.contains(path) else { return }
        diffLoading.insert(path)
        defer { diffLoading.remove(path) }
        if let answer = try? await api.mainCheckout(workspaceId: workspaceID, diff: [path]),
           let diff = answer.diffs?.first(where: { $0.path == path }) {
            diffs[path] = diff
        }
    }

    /// Send one action. The outcome is a line the server writes into this session; a request the server
    /// refuses outright (a 409 without the capability, a 400) is a toast here. True when it was accepted.
    @discardableResult
    func act(workspaceID: String, _ build: (_ requestId: String, _ from: String?) -> MainCheckoutActionPost) async -> Bool {
        let requestId = PublicID.newToken()
        let post = build(requestId, sessionID.isEmpty ? nil : sessionID)
        sending = true
        defer { sending = false }
        do {
            _ = try await api.mainCheckoutAction(workspaceId: workspaceID, post)
            sentWorkspace[requestId] = workspaceID
            return true
        } catch {
            onOutcome(ToastRequest(message: MainCheckoutCopy.Words(l10n).actionFailed, detail: APIClient.failureReason(error),
                                   tone: .error))
            return false
        }
    }

    /// The form under a GIT_IDENTITY_MISSING line: set_identity first, then — only once it is done — the refused
    /// action again under a new request id, through its usual fingerprint check. Returns set_identity's own
    /// result, nil when the runner gave none in time. The outcome lines are written into the session by the server.
    func setIdentity(workspaceID: String, name: String, email: String, retry: MainCheckoutRetry) async -> MainCheckoutActionResult? {
        let requestId = PublicID.newToken()
        let post = MainCheckoutActionPost.setIdentity(root: retry.root, fingerprint: retry.fingerprint, name: name,
                                                      email: email, requestId: requestId,
                                                      from: sessionID.isEmpty ? nil : sessionID)
        sending = true
        defer { sending = false }
        do {
            // A repeat of the same request id returns the first one's outcome, so polling is a re-post.
            var answer = try await api.mainCheckoutAction(workspaceId: workspaceID, post)
            let deadline = Date().addingTimeInterval(Double(Self.actionWaitSeconds))
            while answer.status == "pending", answer.result?.status != "waiting", Date() < deadline {
                try await Task.sleep(nanoseconds: 1_000_000_000)
                answer = try await api.mainCheckoutAction(workspaceId: workspaceID, post)
            }
            sentWorkspace[requestId] = workspaceID
            guard let result = answer.result else { return nil }
            if result.status == "done" {
                await act(workspaceID: workspaceID) { newId, from in .retrying(retry, requestId: newId, from: from) }
            }
            return result
        } catch {
            onOutcome(ToastRequest(message: MainCheckoutCopy.Words(l10n).actionFailed, detail: APIClient.failureReason(error),
                                   tone: .error))
            return nil
        }
    }

    /// How long set_identity waits for the runner before the form lets go (the server's own timeout is longer).
    private static let actionWaitSeconds = 90

    /// The waiting line's Cancel.
    func cancel(workspaceID: String, requestId: String) async {
        do { _ = try await api.cancelMainCheckoutAction(workspaceId: workspaceID, requestId: requestId) }
        catch {
            onOutcome(ToastRequest(message: MainCheckoutCopy.Words(l10n).actionFailed, detail: APIClient.failureReason(error),
                                   tone: .error))
        }
    }

    /// Push the branch as the runner sees it now: Push checks only the HEAD part of the fingerprint,
    /// so a fresh read's is what the person is pushing.
    func push(workspaceID: String) async {
        guard let view = try? await api.mainCheckout(workspaceId: workspaceID) else {
            onOutcome(ToastRequest(message: MainCheckoutCopy.Words(l10n).readFailed, tone: .error))
            return
        }
        await push(view, workspaceID: workspaceID)
    }

    @discardableResult
    func push(_ view: MainCheckoutRead, workspaceID: String) async -> Bool {
        await act(workspaceID: workspaceID) {
            .push(root: view.snapshot.root, fingerprint: view.snapshot.fingerprint, requestId: $0, from: $1)
        }
    }

    /// A blocked checkout's Clean up checkout: today's repair relay (save to a rescue branch, back to HEAD).
    func cleanUp(workspaceID: String) async {
        do { _ = try await api.repoCleanup(workspaceId: workspaceID) }
        catch {
            onOutcome(ToastRequest(message: MainCheckoutCopy.Words(l10n).actionFailed, detail: APIClient.failureReason(error),
                                   tone: .error))
        }
    }
}
