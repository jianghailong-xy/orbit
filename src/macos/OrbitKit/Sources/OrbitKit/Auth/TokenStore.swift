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
    /// The account this app acts in on that server (`X-Orbit-Account`), or nil for the person's own. Held here
    /// because every client of a server is made from its token store; not a secret, and not kept across launches.
    func actingAccount(for serverURL: URL) -> String?
    func setActingAccount(_ id: String?, for serverURL: URL)
}

/// The lock-guarded map both stores keep their acting accounts in.
final class ActingAccounts: @unchecked Sendable {
    private let lock = NSLock()
    private var ids: [String: String] = [:]
    subscript(key: String) -> String? {
        get { lock.lock(); defer { lock.unlock() }; return ids[key] }
        set { lock.lock(); defer { lock.unlock() }; ids[key] = newValue }
    }
}

public extension TokenStore {
    func tokenAsync(for serverURL: URL) async -> String? {
        token(for: serverURL)
    }
    func actingAccount(for serverURL: URL) -> String? { nil }
    func setActingAccount(_ id: String?, for serverURL: URL) {}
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
    private let acting = ActingAccounts()
    public init() {}
    public func actingAccount(for serverURL: URL) -> String? { acting[Self.key(serverURL)] }
    public func setActingAccount(_ id: String?, for serverURL: URL) { acting[Self.key(serverURL)] = id }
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
    /// Protects only the in-memory caches and generation counters — never held across `SecItem*`
    /// IPC so `cachedTokenLookup` on Swift Concurrency cooperative threads never blocks behind
    /// slow or ACL-gated Keychain queries.
    private let cacheLock = NSLock()
    /// Serializes Keychain mutations (`setToken` / `setRefreshToken`) independently of `ioQueue`.
    private let writeLock = NSLock()
    private var cachedTokens: [String: String] = [:]
    private var missingTokens: Set<String> = []
    private var tokenGenerations: [String: UInt64] = [:]
    private var cachedRefreshTokens: [String: String] = [:]
    private var missingRefreshTokens: Set<String> = []
    private var refreshGenerations: [String: UInt64] = [:]
    private let acting = ActingAccounts()
    public func actingAccount(for serverURL: URL) -> String? { acting[account(serverURL)] }
    public func setActingAccount(_ id: String?, for serverURL: URL) { acting[account(serverURL)] = id }
    public init(service: String = "com.orbit.client") { self.service = service }

    private func query(_ account: String) -> [String: Any] {
        [kSecClass as String: kSecClassGenericPassword,
         kSecAttrService as String: service,
         kSecAttrAccount as String: account]
    }

    private func cachedTokenLookup(_ key: String) -> (hit: String??, generation: UInt64) {
        cacheLock.lock()
        defer { cacheLock.unlock() }
        let generation = tokenGenerations[key] ?? 0
        if let hit = cachedTokens[key] { return (.some(hit), generation) }
        if missingTokens.contains(key) { return (.some(nil), generation) }
        return (nil, generation)
    }

    private func storeTokenLookupResult(key: String, generation: UInt64, status: OSStatus, value: String?) {
        cacheLock.lock()
        defer { cacheLock.unlock() }
        guard (tokenGenerations[key] ?? 0) == generation else { return }
        if status == errSecItemNotFound {
            missingTokens.insert(key)
        } else if let value {
            cachedTokens[key] = value
        }
    }

    private func readTokenUncached(key: String) -> String? {
        let lookup = cachedTokenLookup(key)
        if let cached = lookup.hit { return cached }
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        let value: String? = (status == errSecSuccess)
            ? (out as? Data).flatMap { String(data: $0, encoding: .utf8) }
            : nil
        storeTokenLookupResult(key: key, generation: lookup.generation, status: status, value: value)
        return value
    }

    public func token(for serverURL: URL) -> String? {
        readTokenUncached(key: account(serverURL))
    }

    public func tokenAsync(for serverURL: URL) async -> String? {
        let key = account(serverURL)
        if let cached = cachedTokenLookup(key).hit { return cached }
        // Run cold Keychain IPC on a dedicated serial queue without holding `cacheLock` across
        // `SecItemCopyMatching` so blocking Keychain queries never starve the Swift Concurrency
        // cooperative thread pool.
        return await withCheckedContinuation { continuation in
            Self.ioQueue.async { [self] in
                continuation.resume(returning: self.readTokenUncached(key: key))
            }
        }
    }

    public func setToken(_ token: String?, for serverURL: URL) {
        let key = account(serverURL)
        writeLock.lock()
        defer { writeLock.unlock() }
        let writeGen: UInt64 = {
            cacheLock.lock()
            defer { cacheLock.unlock() }
            let next = (tokenGenerations[key] ?? 0) &+ 1
            tokenGenerations[key] = next
            cachedTokens.removeValue(forKey: key)
            missingTokens.remove(key)
            return next
        }()
        SecItemDelete(query(key) as CFDictionary)
        guard let token, let data = token.data(using: .utf8) else {
            cacheLock.lock()
            if (tokenGenerations[key] ?? 0) == writeGen { missingTokens.insert(key) }
            cacheLock.unlock()
            return
        }
        var add = query(key)
        add[kSecValueData as String] = data
        // Readable after first unlock so a push-launched iOS app can reconnect in the
        // background; device-bound (no iCloud Keychain sync) since this is an auth credential.
        // Harmless on macOS, where the default is already broadly accessible.
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
        cacheLock.lock()
        tokenGenerations[key] = (tokenGenerations[key] ?? 0) &+ 1
        cachedTokens.removeValue(forKey: key)
        missingTokens.remove(key)
        cacheLock.unlock()
    }

    private func cachedRefreshTokenLookup(_ key: String) -> (hit: String??, generation: UInt64) {
        cacheLock.lock()
        defer { cacheLock.unlock() }
        let generation = refreshGenerations[key] ?? 0
        if let hit = cachedRefreshTokens[key] { return (.some(hit), generation) }
        if missingRefreshTokens.contains(key) { return (.some(nil), generation) }
        return (nil, generation)
    }

    private func storeRefreshLookupResult(key: String, generation: UInt64, status: OSStatus, value: String?) {
        cacheLock.lock()
        defer { cacheLock.unlock() }
        guard (refreshGenerations[key] ?? 0) == generation else { return }
        if status == errSecItemNotFound {
            missingRefreshTokens.insert(key)
        } else if let value {
            cachedRefreshTokens[key] = value
        }
    }

    public func refreshToken(for serverURL: URL) -> String? {
        let key = refreshAccount(serverURL)
        let lookup = cachedRefreshTokenLookup(key)
        if let cached = lookup.hit { return cached }
        var q = query(key)
        q[kSecReturnData as String] = true
        q[kSecMatchLimit as String] = kSecMatchLimitOne
        var out: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &out)
        let value: String? = (status == errSecSuccess)
            ? (out as? Data).flatMap { String(data: $0, encoding: .utf8) }
            : nil
        storeRefreshLookupResult(key: key, generation: lookup.generation, status: status, value: value)
        return value
    }

    public func setRefreshToken(_ token: String?, for serverURL: URL) {
        let key = refreshAccount(serverURL)
        writeLock.lock()
        defer { writeLock.unlock() }
        let writeGen: UInt64 = {
            cacheLock.lock()
            defer { cacheLock.unlock() }
            let next = (refreshGenerations[key] ?? 0) &+ 1
            refreshGenerations[key] = next
            cachedRefreshTokens.removeValue(forKey: key)
            missingRefreshTokens.remove(key)
            return next
        }()
        SecItemDelete(query(key) as CFDictionary)
        guard let token, let data = token.data(using: .utf8) else {
            cacheLock.lock()
            if (refreshGenerations[key] ?? 0) == writeGen { missingRefreshTokens.insert(key) }
            cacheLock.unlock()
            return
        }
        var add = query(key)
        add[kSecValueData as String] = data
        add[kSecAttrAccessible as String] = kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly
        SecItemAdd(add as CFDictionary, nil)
        cacheLock.lock()
        refreshGenerations[key] = (refreshGenerations[key] ?? 0) &+ 1
        cachedRefreshTokens.removeValue(forKey: key)
        missingRefreshTokens.remove(key)
        cacheLock.unlock()
    }

    private func account(_ url: URL) -> String { url.host ?? url.absoluteString }
    // Separate Keychain account for the refresh token so it lives beside, not on top of, the access
    // token (same host, distinct item).
    private func refreshAccount(_ url: URL) -> String { account(url) + ".refresh" }
}
#endif
