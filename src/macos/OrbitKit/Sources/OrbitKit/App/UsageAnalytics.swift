import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

/// Usage analytics through the Google Analytics 4 Measurement Protocol, with the web's event names
/// (src/web/src/lib/analytics.ts) and Android's (core `UsageAnalytics`). Off until an app calls `start`,
/// which it does only when its Info.plist carries `OrbitGAMeasurementID` and `OrbitGAAPISecret`.
///
/// Nothing a person wrote is sent: a screen is its section and the kind of page on top, never an id; an
/// API call is its endpoint with ids and slugs taken out and its status, never a body or a message.
public enum UsageAnalytics {
    public typealias Sink = @Sendable (_ name: String, _ params: [String: Sendable]) -> Void

    private final class Box: @unchecked Sendable {
        let lock = NSLock()
        var sink: Sink?
    }
    private static let box = Box()
    public static var sink: Sink? {
        get { box.lock.lock(); defer { box.lock.unlock() }; return box.sink }
        set { box.lock.lock(); defer { box.lock.unlock() }; box.sink = newValue }
    }

    /// Reads the build's measurement ID and API secret from Info.plist and starts sending; a build
    /// without them sends nothing.
    public static func start(platform: String, bundle: Bundle = .main, defaults: UserDefaults = .standard) {
        guard let id = bundle.object(forInfoDictionaryKey: "OrbitGAMeasurementID") as? String, !id.isEmpty,
              let secret = bundle.object(forInfoDictionaryKey: "OrbitGAAPISecret") as? String, !secret.isEmpty
        else { return }
        let key = "orbit.analytics.clientID"
        let clientID = defaults.string(forKey: key) ?? {
            let fresh = UUID().uuidString
            defaults.set(fresh, forKey: key)
            return fresh
        }()
        let version = bundle.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? ""
        let sender = MeasurementProtocolSender(measurementID: id, apiSecret: secret, clientID: clientID,
                                               platform: platform, appVersion: version)
        sink = { sender.send($0, $1) }
    }

    public static func track(_ name: String, _ params: [String: Sendable] = [:]) { sink?(name, params) }

    public static func screen(_ name: String) { track("screen_view", ["screen_name": name]) }

    /// `agents/console`: the section, and the kind of page on top of its stack, with its ids left out.
    public static func screenName(_ nav: NavState) -> String {
        guard let top = nav.path.last else { return nav.section.rawValue }
        return "\(nav.section.rawValue)/\(caseName(top))"
    }

    static func caseName(_ value: Any) -> String {
        Mirror(reflecting: value).children.first?.label ?? String(describing: value)
    }

    /// Called for every API response. Reads are not reported; writes and failures are.
    public static func apiCall(method: String, url: URL?, status: Int) {
        guard sink != nil, let url else { return }
        let parts = url.pathComponents.filter { $0 != "/" }
        let path = parts.firstIndex(of: "api").map { Array(parts[($0 + 1)...]) } ?? parts
        let endpoint = endpointPattern(path)
        if status >= 400 { return track("api_error", ["method": method, "endpoint": endpoint, "status": status]) }
        if method == "GET" || method == "HEAD" { return }
        switch coreEvents["\(method) \(endpoint)"] {
        case "login"?: track("login", ["method": endpoint.contains("google") ? "google" : "password"])
        case let named?: track(named)
        case nil: track("api_write", ["method": method, "endpoint": endpoint])
        }
    }

    private static let slugParents: Set<String> = ["articles", "docs", "topics"]

    /// `["sessions", "AbC123", "pin"]` → `/sessions/:id/pin`.
    public static func endpointPattern(_ path: [String]) -> String {
        "/" + path.enumerated().map { i, s in
            let isWord = s.range(of: "^[a-z]+(-[a-z]+)*$", options: .regularExpression) != nil
            let afterSlugParent = i > 0 && slugParents.contains(path[i - 1])
            return isWord && !afterSlugParent ? s : ":id"
        }.joined(separator: "/")
    }

    private static let coreEvents: [String: String] = [
        "POST /sessions": "session_create",
        "POST /sessions/:id/turns/current-work-routing": "message_send",
        "POST /sessions/:id/turns": "message_send",
        "POST /sessions/:id/resume": "message_send",
        "POST /guest-sessions/:id/turns": "message_send",
        "POST /sessions/:id/end": "session_end",
        "POST /sessions/:id/archive": "session_archive",
        "POST /tasks": "task_create",
        "POST /tasks/:id/execute": "task_start",
        "POST /tasks/:id/comments": "task_comment",
        "POST /projects": "project_create",
        "POST /schedules/drafts": "schedule_create",
        "POST /share-links": "share_link_create",
        "POST /runners/:id/install": "engine_install",
        "POST /auth/login": "login",
        "POST /auth/google/exchange": "login",
    ]
}

/// Posts one event at a time to `/mp/collect`, fire and forget: an event that cannot be sent is dropped.
public struct MeasurementProtocolSender: Sendable {
    let measurementID: String
    let apiSecret: String
    let clientID: String
    let platform: String
    let appVersion: String
    var sessionID = Int(Date().timeIntervalSince1970)
    var endpoint = URL(string: "https://www.google-analytics.com/mp/collect")!
    var session: URLSession = .shared

    public func request(_ name: String, _ params: [String: Sendable]) -> URLRequest? {
        var components = URLComponents(url: endpoint, resolvingAgainstBaseURL: false)
        components?.queryItems = [URLQueryItem(name: "measurement_id", value: measurementID),
                                  URLQueryItem(name: "api_secret", value: apiSecret)]
        guard let url = components?.url else { return nil }
        var all: [String: Any] = params
        all["platform"] = platform
        all["app_version"] = appVersion
        all["session_id"] = String(sessionID)
        all["engagement_time_msec"] = 1
        let body: [String: Any] = ["client_id": clientID, "events": [["name": name, "params": all]]]
        guard let data = try? JSONSerialization.data(withJSONObject: body) else { return nil }
        var req = URLRequest(url: url)
        req.httpMethod = "POST"
        req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        req.httpBody = data
        return req
    }

    public func send(_ name: String, _ params: [String: Sendable]) {
        guard let req = request(name, params) else { return }
        session.dataTask(with: req).resume()
    }
}
