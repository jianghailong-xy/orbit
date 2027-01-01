import Foundation

/// `GET /api/free-model-trial`, as far as these clients read it: why the free-model trial is not offered, which is also
/// the server's word on whether the account has a model of its own (web `modelStepDone`).
public struct FreeModelTrial: Decodable, Equatable, Sendable {
    public let reason: String?

    public init(reason: String?) { self.reason = reason }

    /// A signed-in engine, a usable key or an account pool.
    public var hasModel: Bool {
        ["ENGINE_SIGNED_IN", "MODEL_KEY", "ACCOUNT_POOL"].contains(reason ?? "")
    }
}
