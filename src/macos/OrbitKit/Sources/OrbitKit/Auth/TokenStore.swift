import Foundation

/// Stores the JWT per instance (self-hosted means multiple `serverURL`s). The production
/// implementation is the macOS Keychain; tests/Linux use the in-memory one.
public protocol TokenStore: AnyObject, Sendable {
    func token(for serverURL: URL) -> String?
    func tokenAsync(for serverURL: URL) async -> String?
    func setToken(_ token: String?, for serverURL: URL)
    /// The long-lived refresh token, swapped for a fresh access token via `POST /auth/refresh` so an
    /// active client is never forced to re-login. Stored alongside the access token, per host.
    func refreshToken(for serverURL: URL) -> String?
    func setRefreshToken(_ token: String?, for serverURL: URL)
}

public extension TokenStore {
    func tokenAsync(for serverURL: URL) async -> String? {
        token(for: serverURL)
    }
}

/// A sign-in the server accepted but the store didn't keep: the tokens aren't there when read back.
/// On Apple platforms that is a Keychain write the OS refused — an unsigned simulator build has no
/// Keychain entitlement. Surfaced at sign-in, because otherwise the next request goes out without a
/// token, 401s, and drops the user back on the login screen with no reason given.
public struct TokenNotStoredError: Error, Equatable {
    public init() {}
}

/// Non-persistent store for tests, previews, and Linux builds.
public final class InMemoryTokenStore: TokenStore, @unchecked Sendable {
    private var tokens: [String: String] = [:]
    private var refreshTokens: [String: String] = [:]
    private let lock = NSLock()
    public init() {}
    public func token(for serverURL: URL) -> String? {
        lock.lock(); defer { lock.unlock() }
        return tokens[Self.key(serverURL)]
    }
    public func setToken(_ token: String?, for serverURL: URL) {
        lock.lock(); defer { lock.unlock() }
        let k = Self.key(serverURL)
        if let token { tokens[k] = token } else { tokens[k] = nil }
    }
    public func refreshToken(for serverURL: URL) -> String? {
        lock.lock(); defer { lock.unlock() }
        return refreshTokens[Self.key(serverURL)]
    }
    public func setRefreshToken(_ token: String?, for serverURL: URL) {
        lock.lock(); defer { lock.unlock() }
        let k = Self.key(serverURL)
        if let token { refreshTokens[k] = token } else { refreshTokens[k] = nil }
    }
    static func key(_ url: URL) -> String { url.host ?? url.absoluteString }
}

#if canImport(Security)
import Security

/// Keychain-backed token store (one generic-password item per instance host). Shared by the
/// macOS and iOS shells — the Security API is identical on both.
///
/// Caches non-nil tokens in memory so every HTTP request does not hit `securityd` IPC + CSSM
/// Keychain decryption, while invalidating the cache on writes so read-back verification
/// (`TokenNotStoredError` in `APIClient.keepSession`) still reads the real Keychain state.
public final class KeychainTokenStore: TokenStore, @unchecked Sendable {
    private static let ioQueue = DispatchQueue(label: "io.orbitd.keychain", qos: .userInitiated)
    private let service: String
    private let lock = NSLock()
    private var cachedTokens: [String: String] = [:]
    private var missingTokens: Set<String> = []
    private var cachedRefreshTokens: [String: String] = [:]
    private var missingRefreshTokens: Set<String> = []
    public init(service: String = "com.orbit.client") { self.service = service }

    private func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    public func token(for serverURL: URL) -> String? {
        let key = account(serverURL)
        lock.lock()
        defer { lock.unlock() }
        if let hit = cachedTokens[key] { return hit }
        if missingTokens.contains(key) { return nil }
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecItemNotFound {
            missingTokens.insert(key)
            return nil
        }
        guard status == errSecSuccess,
              let data = out as? Data,
              let value = String(data: data, encoding: .utf8) else { return nil }
        cachedTokens[key] = value
        return value
    }

    private func cachedTokenLookup(_ key: String) -> String?? {
        lock.lock()
        defer { lock.unlock() }
        if let hit = cachedTokens[key] { return .some(hit) }
        if missingTokens.contains(key) { return .some(nil) }
        return nil
    }

    public func tokenAsync(for serverURL: URL) async -> String? {
        let key = account(serverURL)
        if let cached = cachedTokenLookup(key) { return cached }
        // Run cold Keychain IPC on a dedicated serial queue so blocking `SecItemCopyMatching`
        // calls never starve the Swift Concurrency cooperative thread pool.
        return await withCheckedContinuation { continuation in
            Self.ioQueue.async { [self] in
                continuation.resume(returning: self.token(for: serverURL))
            }
        }
    }

    public func setToken(_ token: String?, for serverURL: URL) {
        let key = account(serverURL)
        lock.lock()
        defer { lock.unlock() }
        cachedTokens.removeValue(forKey: key)
        missingTokens.remove(key)
        SecItemDelete(query(key) as CFDictionary)
        guard let token, let data = token.data(using: .utf8) else {
            missingTokens.insert(key)
            return
        }
        var add = query(key)
        add[kSecValueData as String] = data
        // Readable after first unlock so a push-launched iOS app can reconnect in the
        // background; device-bound (no iCloud Keychain sync) since this is an auth credential.
        // Harmless on macOS, where the default is already broadly accessible.
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }

    public func refreshToken(for serverURL: URL) -> String? {
        let key = refreshAccount(serverURL)
        lock.lock()
        defer { lock.unlock() }
        if let hit = cachedRefreshTokens[key] { return hit }
        if missingRefreshTokens.contains(key) { return nil }
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        if status == errSecItemNotFound {
            missingRefreshTokens.insert(key)
            return nil
        }
        guard status == errSecSuccess,
              let data = out as? Data,
              let value = String(data: data, encoding: .utf8) else { return nil }
        cachedRefreshTokens[key] = value
        return value
    }

    public func setRefreshToken(_ token: String?, for serverURL: URL) {
        let key = refreshAccount(serverURL)
        lock.lock()
        defer { lock.unlock() }
        cachedRefreshTokens.removeValue(forKey: key)
        missingRefreshTokens.remove(key)
        SecItemDelete(query(key) as CFDictionary)
        guard let token, let data = token.data(using: .utf8) else {
            missingRefreshTokens.insert(key)
            return
        }
        var add = query(key)
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
    }

    private func account(_ url: URL) -> String { url.host ?? url.absoluteString }
    // Separate Keychain account for the refresh token so it lives beside, not on top of, the access
    // token (same host, distinct item).
    private func refreshAccount(_ url: URL) -> String { account(url) + ".refresh" }
}
#endif
