import Foundation

// Account DTOs mirroring auth.controller (change-password) and users.controller (PATCH /users/me).

/// POST /auth/change-password
public struct ChangePasswordRequest: Encodable, Sendable {
    public let currentPassword: String
    public let newPassword: String
    public init(currentPassword: String, newPassword: String) {
        self.currentPassword = currentPassword
        self.newPassword = newPassword
    }
}

/// PATCH /users/me — the account's own name, the one thing on it its owner changes themselves.
public struct UpdateProfileRequest: Encodable, Sendable {
    public let name: String
    public init(name: String) { self.name = name }
}
