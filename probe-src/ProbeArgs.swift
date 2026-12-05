import SwiftUI
import OrbitKit
import ObjectiveC

// T10 real-stack probe, adapted from T6's harness (docs/evidence/all-projects-automatic-apple/probe-harness):
// signs in to the real stack named by `-orbit.instance` with `-probe.email` / `-probe.password`, then routes.
enum ProbeArgs {
    static func wipeIfFresh() {
        guard ProcessInfo.processInfo.arguments.contains("-probe.fresh"),
              let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask).first
        else { return }
        try? FileManager.default.removeItem(at: support.appendingPathComponent("Orbit"))
    }

    static var colorScheme: ColorScheme? {
        ProcessInfo.processInfo.arguments.contains("-probe.dark") ? .dark : .light
    }

    /// Every non-GET /api request the app sends, and the server's answer, appended to `-probe.log`.
    static func installLogger() {
        let meta: AnyClass = object_getClass(URLSessionConfiguration.self)!
        let original = class_getClassMethod(URLSessionConfiguration.self, NSSelectorFromString("defaultSessionConfiguration"))!
        let replacement = class_getClassMethod(URLSessionConfiguration.self, #selector(URLSessionConfiguration.probe_default))!
        _ = meta
        method_exchangeImplementations(original, replacement)
        ProbeLog.line("logger installed")
    }

    @MainActor
    static func land(_ model: AppModel) async {
        let d = UserDefaults.standard
        if !model.signedIn {
            model.instanceField = d.string(forKey: "orbit.instance") ?? ""
            model.email = d.string(forKey: "probe.email") ?? ""
            model.password = d.string(forKey: "probe.password") ?? ""
            await model.login()
            ProbeLog.line("login: signedIn=\(model.signedIn) error=\(model.errorText ?? "-")")
        } else {
            ProbeLog.line("already signed in")
        }
        await model.agents?.load()
        for _ in 0..<3 {
            try? await Task.sleep(for: .seconds(2))
            if let session = d.string(forKey: "probe.session") {
                model.openProjectCoordinator(sessionID: session, agentID: d.string(forKey: "probe.agent"))
            } else if let project = d.string(forKey: "probe.sessions") {
                if let agent = d.string(forKey: "probe.agent") { model.selectedAgentID = agent }
                model.openProjectSessions(project, inColumn: false)
            } else if let project = d.string(forKey: "probe.project") {
                model.openProject(project)
            }
        }
        ProbeLog.line("routed")
    }
}

enum ProbeLog {
    static let lock = NSLock()
    static func line(_ text: String) {
        let stamp = ISO8601DateFormatter().string(from: Date())
        let entry = "\(stamp) \(text)\n"
        NSLog("PROBE %@", text)
        lock.lock(); defer { lock.unlock() }
        var paths: [URL] = []
        if let p = UserDefaults.standard.string(forKey: "probe.log") { paths.append(URL(fileURLWithPath: p)) }
        #if os(iOS)
        if let docs = FileManager.default.urls(for: .documentDirectory, in: .userDomainMask).first {
            paths.append(docs.appendingPathComponent("probe-requests.log"))
        }
        #endif
        for url in paths {
            if let h = try? FileHandle(forWritingTo: url) {
                h.seekToEndOfFile(); h.write(entry.data(using: .utf8)!); try? h.close()
            } else {
                try? entry.write(to: url, atomically: true, encoding: .utf8)
            }
        }
    }
}

extension URLSessionConfiguration {
    /// Swapped with `defaultSessionConfiguration`: calling it calls the original.
    @objc class func probe_default() -> URLSessionConfiguration {
        let cfg = probe_default()
        cfg.protocolClasses = [ProbeURLProtocol.self] + (cfg.protocolClasses ?? [])
        return cfg
    }
}

final class ProbeURLProtocol: URLProtocol {
    static let handled = "probe.handled"
    static let session = URLSession(configuration: .ephemeral)
    private var probeTask: URLSessionDataTask?

    override class func canInit(with request: URLRequest) -> Bool {
        guard URLProtocol.property(forKey: handled, in: request) == nil else { return false }
        let method = request.httpMethod ?? "GET"
        return method != "GET" && method != "HEAD" && (request.url?.path.hasPrefix("/api") ?? false)
    }

    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    private static func read(_ stream: InputStream?) -> Data? {
        guard let stream else { return nil }
        stream.open(); defer { stream.close() }
        var data = Data()
        var buffer = [UInt8](repeating: 0, count: 16384)
        while stream.hasBytesAvailable {
            let n = stream.read(&buffer, maxLength: buffer.count)
            if n <= 0 { break }
            data.append(buffer, count: n)
        }
        return data
    }

    override func startLoading() {
        let body = request.httpBody ?? Self.read(request.httpBodyStream)
        let copy = (request as NSURLRequest).mutableCopy() as! NSMutableURLRequest
        URLProtocol.setProperty(true, forKey: Self.handled, in: copy)
        copy.httpBodyStream = nil
        copy.httpBody = body
        let method = request.httpMethod ?? "?"
        let path = request.url?.path ?? "?"
        let isLogin = path.hasSuffix("/auth/login")
        let bodyText = isLogin ? "<login body withheld>" : (body.flatMap { String(data: $0, encoding: .utf8) } ?? "")
        ProbeLog.line("REQUEST \(method) \(path) BODY \(bodyText)")
        probeTask = Self.session.dataTask(with: copy as URLRequest) { [weak self] data, response, error in
            guard let self else { return }
            if let error {
                ProbeLog.line("RESPONSE \(method) \(path) ERROR \(error)")
                self.client?.urlProtocol(self, didFailWithError: error)
                return
            }
            let status = (response as? HTTPURLResponse)?.statusCode ?? 0
            let text = isLogin ? "<token withheld>" : String((data.flatMap { String(data: $0, encoding: .utf8) } ?? "").prefix(2000))
            ProbeLog.line("RESPONSE \(method) \(path) HTTP \(status) BODY \(text)")
            if let response { self.client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed) }
            if let data { self.client?.urlProtocol(self, didLoad: data) }
            self.client?.urlProtocolDidFinishLoading(self)
        }
        probeTask?.resume()
    }

    override func stopLoading() { probeTask?.cancel() }
}
