import Foundation

// Which page of THIS deployment a tapped link opens in the app, beyond the objects
// `OrbitLinkParser` turns into cards.
//
// A card is for a link written in prose; this is for a link somebody taps: a step's "Open"
// (`https://orbitd.io/runners`), a universal link from another app. The web serves many more
// pages than the four object kinds, and each one the app has a screen for opens that screen here
// rather than leaving for Safari. A page the app has no screen for (`/help`, `/admin`, `/s/…`,
// `/runners/<id>/browser`, a Settings page the phone does not have…) answers nil and still leaves,
// which is the honest answer for it.
//
// Kept apart from `OrbitLinkParser.target(forPageURL:)` on purpose: that table is shared with the
// web (`orbit-link.fixture.json`) and decides which pasted URLs become cards, which these must not.

/// A page of the deployment that has a screen in the app.
public enum OrbitPage: Equatable, Sendable {
    /// `/` — the app's own landing.
    case home
    /// A section's own page: `/projects`, `/tasks`, `/wiki`, `/scheduled`, `/following`, `/drive`,
    /// and Machines & models (`/runners`, `/infrastructure`).
    case section(AppSection)
    /// One machine's page: `/runners/<id>`, `/settings/machines/<id>`. The id as the link spelled it.
    case machine(String)
    /// A new conversation on one machine: `/runners/<id>/new`.
    case newSessionOnMachine(String)
    /// Settings, on one of its pages, or its own list for `/settings` and a page the app has as a
    /// row of that list rather than a page (Appearance).
    case settings(SettingsPage?)
    /// A project's task: `/projects/<id>/tasks/<task>`. Opened as any task link is, which puts it over
    /// its project's page. Public spelling.
    case task(String)
    /// A project's page reached through one of its own sub-pages (`/projects/<id>/landings`).
    case project(String)
    /// A wiki entry: `/wiki/<space>/e/<id>`. Public spelling.
    case wikiEntry(String)
    /// One watch on Following: `/following?watch=<id>`.
    case watch(String)
    /// One schedule on Scheduled: `/scheduled?id=<id>`.
    case schedule(String)
}

public enum OrbitPageLink {
    /// The page a URL of this deployment opens in the app, or nil for another server's URL or a
    /// page the app has no screen for. Object pages (`/tasks/<id>`, `/sessions/<id>`, …) are
    /// `OrbitLinkParser`'s and are asked of it first; this answers for the rest.
    public static func page(forPageURL url: String, host: String) -> OrbitPage? {
        guard let parts = OrbitLinkParser.splitAbsoluteURL(url),
              let own = OrbitLinkParser.splitAbsoluteURL(host.contains("://") ? host : "https://\(host)"),
              parts.host == own.host, parts.port == own.port else { return nil }
        let segments = parts.path.split(separator: "/").map(String.init)
        let query = URLComponents(string: url)?.queryItems ?? []
        func param(_ name: String) -> String? {
            guard let value = query.first(where: { $0.name == name })?.value, !value.isEmpty else { return nil }
            return value
        }
        func publicID(_ raw: String) -> String? {
            PublicID.toUUID(raw) == nil ? nil : PublicID.toPublic(raw)
        }

        switch segments.first {
        case nil: return .home
        case "projects":
            if segments.count == 1 { return .section(.projects) }
            guard let project = publicID(segments[1]) else { return nil }
            if segments.count == 4, segments[2] == "tasks", let task = publicID(segments[3]) {
                return .task(task)
            }
            if segments.count == 3, segments[2] == "landings" { return .project(project) }
            return nil
        case "tasks" where segments.count == 1: return .section(.tasks)
        case "wiki":
            if segments.count == 1 { return .section(.wiki) }
            if segments.count == 4, segments[2] == "e", let entry = publicID(segments[3]) { return .wikiEntry(entry) }
            return nil
        case "scheduled" where segments.count == 1:
            return param("id").map(OrbitPage.schedule) ?? .section(.scheduled)
        case "following" where segments.count == 1:
            return param("watch").map(OrbitPage.watch) ?? .section(.following)
        case "drive" where segments.count == 1: return .section(.drive)
        case "infrastructure" where segments.count == 1: return .section(.runners)
        case "runners":
            switch segments.count {
            case 1: return .section(.runners)
            // `/runners/register` is the welcome card's address: Machines & models is where adding one starts here.
            case 2: return segments[1] == "register" ? .section(.runners) : .machine(segments[1])
            case 3 where segments[2] == "new": return .newSessionOnMachine(segments[1])
            default: return nil   // `/runners/<id>/browser` has no screen here
            }
        case "settings":
            return settings(Array(segments.dropFirst()))
        default:
            return nil
        }
    }

    /// The web's Settings addresses the app has a page for.
    private static func settings(_ rest: [String]) -> OrbitPage? {
        switch rest {
        case []:                              return .settings(nil)
        case ["general"]:                     return .settings(.general)
        case ["notifications"]:               return .settings(.notifications)
        case ["appearance"]:                  return .settings(nil)
        case ["storage"]:                     return .settings(.storage)
        case ["profile"], ["account"]:        return .settings(.profile)
        case ["shared-links"]:                return .settings(.sharedLinks)
        case ["access-tokens"]:               return .settings(.accessTokens)
        case ["integrations", "github"]:      return .settings(.github)
        case ["providers"]:                   return .settings(.providers)
        case ["providers", "routing"], ["providers", "tiers"], ["routing-report"]:
            return .settings(.modelRouting)
        case ["terminals"]:                   return .section(.runners)
        case let path where path.count == 2 && path[0] == "machines" && path[1] != "new" && path[1] != "managed":
            return .machine(path[1])
        default:                              return nil
        }
    }
}
