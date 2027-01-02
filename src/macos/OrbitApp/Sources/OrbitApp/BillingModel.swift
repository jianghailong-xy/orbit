import Foundation
import Observation
import OrbitKit

/// Settings → Billing (`GET /account/billing`, `/account/billing/entries`): the account's plan, balance,
/// period core-hours, and paginated balance entries. Shared with Settings → Sandboxes' cloud-time notice.
@MainActor
@Observable
final class BillingModel {
    private(set) var view: AccountBillingView?
    private(set) var loadState = ListLoadState()
    var errorText: String?

    private(set) var entries: [BillingEntryView] = []
    private(set) var nextBefore: String?
    private(set) var entriesLoadState = ListLoadState()
    private(set) var entriesLoadingMore = false
    var entriesErrorText: String?

    private var frozenForTests = false
    private let api: APIClient

    init(baseURL: URL, tokenStore: TokenStore, session: URLSession = .orbitREST) {
        api = APIClient(baseURL: baseURL, tokenStore: tokenStore, session: session)
    }

    func load() async {
        guard !frozenForTests else { return }
        if !loadState.hasLoaded { loadState.begin() }
        do {
            let next = try await api.accountBilling()
            view = next
            errorText = nil
            loadState.succeed()
        } catch is CancellationError {
        } catch {
            errorText = APIClient.failureReason(error)
            if !loadState.hasLoaded { loadState.fail() }
        }
    }

    func loadEntriesFirstPage() async {
        guard !frozenForTests else { return }
        entriesLoadState.begin()
        entriesErrorText = nil
        do {
            let page = try await api.accountBillingEntries()
            entries = page.entries
            nextBefore = page.nextBefore
            entriesLoadState.succeed()
        } catch is CancellationError {
        } catch {
            entriesErrorText = APIClient.failureReason(error)
            entriesLoadState.fail()
        }
    }

    func loadMoreEntries() async {
        guard !frozenForTests, let before = nextBefore, !entriesLoadingMore else { return }
        entriesLoadingMore = true
        entriesErrorText = nil
        defer { entriesLoadingMore = false }
        do {
            let page = try await api.accountBillingEntries(before: before)
            var seen = Set(entries.map(\.id))
            let added = page.entries.filter { seen.insert($0.id).inserted }
            entries.append(contentsOf: added)
            nextBefore = page.nextBefore
        } catch is CancellationError {
        } catch {
            entriesErrorText = APIClient.failureReason(error)
        }
    }

    func seedForTests(view: AccountBillingView, entries: [BillingEntryView] = [], nextBefore: String? = nil) {
        frozenForTests = true
        self.view = view
        self.errorText = nil
        self.loadState.succeed()
        self.entries = entries
        self.nextBefore = nextBefore
        self.entriesErrorText = nil
        self.entriesLoadState.succeed()
    }
}
