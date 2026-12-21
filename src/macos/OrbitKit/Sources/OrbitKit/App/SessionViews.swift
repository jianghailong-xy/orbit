import Foundation

/// The lifecycle views a session list filters to (the `?view=` query param). Lifecycle is independent
/// from execution state: Open may contain succeeded sessions and Completed may contain failures.
/// All lists Open and Completed together and never includes Trash (docs/mocks/session-scope-all).
public enum SessionView: String, CaseIterable, Sendable, Identifiable {
    case all, open, completed, trash
    public var id: String { rawValue }
    public var title: String {
        switch self {
        case .all:       return "All"
        case .open:      return "Open"
        case .completed: return "Completed"
        case .trash:     return "Trash"
        }
    }
    /// The canonical value sent to `GET /sessions?view=`. ``APIClient`` transparently retries the
    /// legacy transport spelling when talking to a pre-Completed control plane.
    public var queryValue: String {
        switch self {
        case .all:       return "all"
        case .open:      return "open"
        case .completed: return "completed"
        case .trash:     return "trash"
        }
    }

    var lifecycleState: SessionLifecycleState? {
        switch self {
        case .all:       return nil
        case .open:      return .open
        case .completed: return .completed
        case .trash:     return .trash
        }
    }

    /// Pre-Completed query spelling, confined to the transport compatibility layer.
    var legacyQueryValue: String {
        switch self {
        case .all:       return "active"
        case .open:      return "active"
        case .completed: return "archived"
        case .trash:     return "deleted"
        }
    }

    /// Whether the list draws with Open's placement rules (Pinned first, Needs you, empty folders,
    /// project completion action): true for Open and All, mirroring web's `drawnAsOpen`.
    public var isDrawnAsOpen: Bool { self == .open || self == .all }

    /// The cases offered in the console's switcher, in menu order (`All` first, matching web).
    public static let pickerCases: [SessionView] = [.all, .open, .completed, .trash]
}

/// Shared product wording for the session completion operation.
public enum SessionCompletionPresentation {
    public static let actionTitle = "Complete"
}

/// One width policy for the iOS session column. `nil` size classes reach the regular shell because
/// `OrbitiOSApp.RootView` switches to the compact shell only for an explicit `.compact`; callers map
/// that same fact to `isCompactWidth` so the row density and lifecycle control never disagree.
public enum SessionListPresentation: Equatable, Sendable {
    case compact
    case regular

    public static func resolve(isCompactWidth: Bool) -> SessionListPresentation {
        isCompactWidth ? .compact : .regular
    }

    public var showsPersistentScope: Bool { self == .regular }

    /// Whether the search field sits in the bottom toolbar, where a thumb reaches it, rather than in
    /// the drawer under the navigation bar. The phone's list only — and only on a system that draws
    /// a bottom search field (iOS 26), which the view checks.
    public var searchesFromBottom: Bool { self == .compact }
}

/// The relative timestamp at the trailing edge of a session-list row. A settled row dates its last
/// activity ("3m ago"); a working row reports how long the turn in flight has been going ("12m").
///
/// The two cannot come from the same clock. `lastTurnAt` is rewritten on every state move, so on a
/// running session it always sits seconds behind now: reading it beside a spinner produced a column
/// of identical "just now" labels, which is why the working row used to show nothing at all. But
/// showing nothing loses the one thing worth knowing when six rows are spinning at once — which of
/// them has been at it for forty minutes. `currentTurnStartedAt` is that clock, and an older
/// control plane that doesn't send it leaves the row bare exactly as before.
public enum SessionListTime {
    public static func format(for session: Session, now: Date = Date(),
                              calendar: Calendar = .current) -> String? {
        if case .spinner = SessionStatusGlyph.make(for: session, now: now).shape {
            guard let started = session.currentTurnStartedAt else { return nil }
            return RelativeTime.elapsed(started, now: now)
        }
        // When the row was listed, so the time agrees with where it sits (owner 2026-11-26): since a
        // reply moves `listedAt`, what `lastTurnAt` alone still says is liveness, not news.
        guard let timestamp = session.listedAt ?? session.createdAt else { return nil }
        return listed(timestamp, now: now, calendar: calendar)
    }

    /// The settled row's label, counted the way its recency heading (`SessionTimeGrouping`) counts:
    /// by calendar day, with the same calendar and day cuts. `RelativeTime.format` counts elapsed
    /// 24-hour periods, so something listed at 20:00 two days ago read "1d ago" at 10:00 under
    /// "2–7 days ago". Per heading:
    /// - Today: minutes and hours, as `RelativeTime.format` says them.
    /// - Yesterday: hours under 24 h (`RelativeTime.format`), else "1d ago" — never "2d", even
    ///   across a 25-hour daylight-saving day.
    /// - 2–7 days ago: calendar days, "2d ago" … "7d ago".
    /// - 8–30 days ago: whole weeks of calendar days, "1w ago" … "4w ago" (8–13 days → 1w,
    ///   28–30 → 4w), where elapsed time would have turned to a month/day date from 28 days.
    /// - Older: `RelativeTime.format`'s month/day date (at least 30 elapsed days by then).
    static func listed(_ iso: String, now: Date, calendar: Calendar) -> String? {
        guard let date = RelativeTime.parse(iso) else { return nil }
        let cuts = SessionTimeGrouping.DayCuts(now: now, calendar: calendar)
        let days = { calendar.dateComponents([.day], from: calendar.startOfDay(for: date), to: cuts.today).day ?? 0 }
        switch SessionTimeGrouping.bucketIndex(at: iso, cuts: cuts) {
        case 1 where now.timeIntervalSince(date) >= 86_400: return "1d ago"
        case 2: return "\(days())d ago"
        case 3: return "\(days() / 7)w ago"
        default: return RelativeTime.format(iso, now: now)
        }
    }
}

public enum SessionFilter {
    /// Remove an authoritatively missing record from a loaded list. Idempotent so duplicate 404s
    /// from a control nudge and focused-detail poll cannot resurrect or otherwise disturb rows.
    public static func removing(_ id: String, from sessions: [Session]) -> [Session] {
        sessions.filter { $0.id != id }
    }

    /// Leave out every session in `ids`: the rows this device is moving to Trash, which a list read
    /// that left before the move would otherwise bring back. With none — nearly always — `sessions`
    /// comes back as it was, uncopied.
    public static func removing(_ ids: Set<String>, from sessions: [Session]) -> [Session] {
        ids.isEmpty ? sessions : sessions.filter { !ids.contains($0.id) }
    }

    /// Sessions belonging to one agent. The list payload nests the agent as `agent.id` (the flat
    /// `agentId` is absent there), so that's the primary key; the flat field is the fallback because
    /// `POST /sessions` answers with the reverse shape — a flat `agentId`, no nested agent — and that
    /// record is registered straight into the loaded lists, where it would otherwise match no agent
    /// and vanish from the list that just created it. Both are the same id (see `AppModel.agentID`).
    /// Server order (listedAt desc) is preserved.
    public static func forAgent(_ sessions: [Session], agentID: String) -> [Session] {
        sessions.filter { ($0.agent?.id ?? $0.agentId) == agentID }
    }

    /// Keep only sessions carrying the given tag — the list's tag filter chip. Order is preserved,
    /// so the result stays console-sorted (pinned-first, then recency).
    public static func withTag(_ sessions: [Session], tagID: String) -> [Session] {
        sessions.filter { ($0.tags ?? []).contains { $0.id == tagID } }
    }

    /// Sessions belonging to one agent, scoped for a specific Agent-console tab — mirrors the web
    /// Agent console. Every non-completed session returned by the Open query stays visible there;
    /// there is no separate System list.
    ///
    /// Open and Trash are re-sorted client-side by the shared rule (`consoleSorted`), so a row a live
    /// update patched in lands where the server would put it; only Open honours pins. Completed is
    /// the one exception: the server orders it by completion time (newest completed first) and deliberately
    /// ignores pinning, and that timestamp isn't in the list payload, so the client can't reproduce
    /// it — the server order is preserved verbatim, exactly as web's AgentView does
    /// (`if view === 'completed' return rows`). Without these two rules the clients disagree on order.
    public static func forAgent(_ sessions: [Session], agentID: String, view: SessionView) -> [Session] {
        // Scheduled runs and a schedule's change conversations (runSource SCHEDULE / SCHEDULE_CHANGE)
        // stay out of workspace session lists; they are reached from Scheduled, notifications, or direct links.
        let scoped = forAgent(sessions, agentID: agentID).filter {
            $0.runSource != "SCHEDULE_CHANGE" && $0.runSource != "SCHEDULE"
        }
        return view == .completed ? scoped : consoleSorted(scoped, pinnedFirst: view.isDrawnAsOpen)
    }

    /// Order a per-agent console list by the shared rule (contracts/session-list-order.fixtures.json):
    /// pinned sessions first when `pinnedFirst` (Open), then `listedAt` descending (`createdAt` when
    /// null), then `createdAt` descending, then id ascending. `lastTurnAt` is never a key: it moves
    /// with every streamed event. Instants are compared as parsed dates, so fractional-second and
    /// offset spellings agree.
    static func consoleSorted(_ sessions: [Session], pinnedFirst: Bool = true) -> [Session] {
        func instant(_ iso: String?) -> Date { iso.flatMap(RelativeTime.parse) ?? .distantPast }
        return sessions.sorted { a, b in
            if pinnedFirst, (a.pinnedAt != nil) != (b.pinnedAt != nil) { return a.pinnedAt != nil }
            let la = instant(a.listedAt ?? a.createdAt), lb = instant(b.listedAt ?? b.createdAt)
            if la != lb { return la > lb }
            let ca = instant(a.createdAt), cb = instant(b.createdAt)
            if ca != cb { return ca > cb }
            return a.id < b.id
        }
    }

    /// The shared order without the pin: what every section but Pinned is ordered by.
    static func listedOrder(_ sessions: [Session]) -> [Session] { consoleSorted(sessions, pinnedFirst: false) }
}
