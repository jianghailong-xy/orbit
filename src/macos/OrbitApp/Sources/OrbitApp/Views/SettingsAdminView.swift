import SwiftUI
import OrbitKit

// Admin user-management views (role-gated) and the macOS Settings page registry (`SettingsMacPage`).

// MARK: - Admin

struct AdminUsersView: View {
    @Environment(AppModel.self) private var model
    /// How this list's rows navigate. Defaults to the three-column shape; the compact shell, whose
    /// stack knows its own pushes, passes `.push` — which is also what gives the compact section a
    /// user's record to show at all.
    var rowNavigation: SessionRowNavigation = .selection
    @State private var showNew = false

    var body: some View {
        @Bindable var model = model
        if let admin = model.admin {
            // Admin's stack projection — the account on top — and only where there is a detail
            // column to select into.
            List(selection: rowNavigation == .selection ? $model.selectedUserID : nil) {
                ForEach(admin.users) { u in
                    row(u)
                }
            }
            .orbitRevealSurface()   // macOS: reveal the unified `orbitSurface`
            .overlay {
                if admin.users.isEmpty {
                    ContentUnavailableView(admin.loading ? "Loading…" : "No users", systemImage: "person.3")
                }
            }
            .navigationTitle("Admin")
            .toolbar {
                ToolbarItem {
                    Button { showNew = true } label: { Label("New user", systemImage: "person.badge.plus") }
                }
            }
            .task { await admin.load() }
            .sheet(isPresented: $showNew) { NewUserSheet(admin: admin) }
        } else {
            ProgressView()
        }
    }

    /// One row, wrapped for the container it is in — the three-column `List`'s selection, or the
    /// compact row's own destination on Admin's stack.
    @ViewBuilder private func row(_ u: User) -> some View {
        let row = VStack(alignment: .leading, spacing: 2) {
            Text(u.name?.isEmpty == false ? u.name! : u.email).lineLimit(1)
            Text("\(u.email) · \(u.role ?? "MEMBER")")
                .font(.orbitListSubtitle).foregroundStyle(.secondary).lineLimit(1)
        }
        switch rowNavigation {
        case .selection:
            row.tag(u.id)
        case .push:
            // A `Button`, not a `NavigationLink(value:)`: the link's disclosure indicator has no
            // usable hiding place on iOS 17/18 (see `AppModel.push`). `.foregroundStyle(.primary)`:
            // a button's label otherwise inherits the accent tint, and the row is unchanged by
            // design (only the wrapper is new).
            Button { model.push(.userDetail(userID: u.id)) } label: {
                row.foregroundStyle(.primary)
            }
        }
    }
}

struct AdminUserDetailView: View {
    @Environment(AppModel.self) private var model
    /// The account to show. The compact stack hands the page the id its own frame carries; the
    /// three-column detail passes nothing and reads the section's stack instead (the same frame).
    var userID: String? = nil
    var body: some View {
        if let admin = model.admin, let id = userID ?? model.selectedUserID, let u = admin.user(id) {
            Form {
                Section {
                    LabeledContent("Email", value: u.email)
                    if let n = u.name, !n.isEmpty { LabeledContent("Name", value: n) }
                    if let created = u.createdAt { LabeledContent("Created", value: created) }
                }
                Section("Role") {
                    Picker("Role", selection: Binding(
                        get: { u.role ?? "MEMBER" },
                        set: { r in Task { await admin.setRole(u.id, r) } }
                    )) {
                        Text("Member").tag("MEMBER")
                        Text("Admin").tag("ADMIN")
                    }
                    .pickerStyle(.segmented)
                }
                Section {
                    Button("Delete user", role: .destructive) { Task { await admin.delete(u.id) } }
                }
                if let pw = admin.revealedPassword {
                    Section("Generated password — copy now, shown once") {
                        Text(pw).font(.callout).fontDesign(.monospaced).textSelection(.enabled)
                        Button("Dismiss") { admin.revealedPassword = nil }
                    }
                }
            }
            .orbitRevealSurface()   // macOS: reveal the unified `orbitSurface` behind the grouped form
            .formStyle(.grouped)
            .navigationTitle(u.name?.isEmpty == false ? u.name! : u.email)
        } else {
            ContentUnavailableView("Select a user", systemImage: "person",
                                   description: Text("Role and account actions appear here."))
        }
    }
}

struct NewUserSheet: View {
    let admin: AdminModel
    @Environment(\.dismiss) private var dismiss
    @State private var email = ""
    @State private var name = ""

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            Text("New user").font(.headline)
            TextField("Email", text: $email)
            TextField("Name (optional)", text: $name)
            Text("A strong password is generated and shown once after creating.")
                .font(.orbitLabel).foregroundStyle(.secondary)
            HStack {
                Spacer()
                Button("Cancel") { dismiss() }
                Button("Create") {
                    Task { await admin.createUser(email: email, name: name.isEmpty ? nil : name) }
                    dismiss()
                }
                .keyboardShortcut(.return)
                .disabled(email.isEmpty)
            }
        }
        .padding(20)
        .frame(width: 380)
    }
}

#if os(macOS)
/// The Mac's Settings entries, one page each, in the web's sidebar order (Personal, Integrations, Machines).
enum SettingsMacPage: String, CaseIterable, Identifiable {
    case general, notifications, appearance, storage, sandboxes, profile, sharedLinks, accessTokens, secrets, updates, github, machines, thisMac
    // Providers (task 357IEEfGVGpReQ3DaE6ob): the web's Providers group.
    case apiKeys, pools, routing
    var id: String { rawValue }

    var title: String {
        switch self {
        case .general: return "General"
        case .notifications: return "Notifications"
        case .appearance: return "Appearance"
        case .storage: return SettingsHome.title(.storage)
        case .sandboxes: return SettingsHome.title(.sandboxes)
        case .sharedLinks: return "Shared links"
        case .secrets: return "Secrets"
        case .apiKeys: return "API keys"
        case .pools: return "Account pools"
        case .routing: return ModelRouting.title
        case .profile: return "Profile"
        case .accessTokens: return "Access tokens"
        case .github: return "GitHub"
        case .machines: return "Machines & models"
        case .thisMac: return "This Mac"
        case .updates: return "Updates"
        }
    }

    var symbol: String {
        switch self {
        case .general: return "gearshape"
        case .notifications: return "bell"
        case .appearance: return "sun.max"
        case .storage: return SettingsHome.systemImage(.storage)
        case .sandboxes: return SettingsHome.systemImage(.sandboxes)
        case .sharedLinks: return "link"
        case .secrets: return "lock"
        case .apiKeys: return "cloud"
        case .pools: return "square.stack.3d.up"
        case .routing: return "list.number"
        case .profile: return "person"
        case .accessTokens: return "key"
        case .github: return "chevron.left.forwardslash.chevron.right"
        case .machines: return "desktopcomputer"
        case .thisMac: return "laptopcomputer"
        case .updates: return "arrow.down.circle"
        }
    }

    /// The line under the page's title, as the web's pages have one.
    var subtitle: String {
        switch self {
        case .general: return "How new sessions start, account-wide."
        // The web's Notifications and Appearance pages have a title and no line under it.
        case .notifications, .appearance, .storage: return ""
        case .sandboxes: return AccountSandboxes.pageDescription
        case .sharedLinks: return SharedLinksList.subtitle
        case .secrets: return "Keys you gave your agents. Orbit never shows a value again, not even to you. An agent can only get a key when you approve it on its request, and only on the machine that session runs on."
        case .apiKeys: return "Keys on your account, usable from every machine and billed per token."
        case .pools: return ProvidersOverview.accountPoolsDetail
        case .routing: return ModelRouting.description
        // The web's Profile page has a title and no line under it.
        case .profile: return ""
        case .accessTokens: return "Let your scripts and the orbit CLI use the Orbit API as you, with only the access you give each token. Treat a token like a password."
        case .github: return "Clone your repositories into workspaces, and land work back to them."
        case .machines: return "Where your agents run, and whose model quota they spend."
        case .thisMac: return "Manage the background Orbit runner on this Mac, its network proxy, and local logs."
        case .updates: return "How this app keeps itself up to date."
        }
    }
}

/// The one-line row descriptions the web's Settings pages draw (`PERSONAL_SETTINGS` in shared/src/settingsIndex.ts),
/// where OrbitKit's `SettingsCopy` holds the longer hint the web keeps for the tooltip. Mac only.
enum SettingsMacCopy {
    static let defaultPermissionModeLine = "The mode a new session starts in, unless the composer picks another."
    static let suggestedRepliesLine = "When a Claude turn ends, the empty message box offers what you'd probably type next."
    static let sessionRecapsLine = "Session lists show a one-line summary of each conversation instead of its raw last reply."
    static let letSessionsOrchestrateLine = "Sessions can start and manage other sessions, and manage agents and runners, via the orbit MCP tools."
    static let defaultPermissionModeFull = "The mode a new session starts in, unless the composer picks another. Account-wide: the mode is a property of the run, not of the workspace it runs in."
    static let routeByTierLine = "Task runs and SubAgents run on a model of the tier their work needs."
    static let runPinnedElsewhere = "Run pinned tasks elsewhere"
    static let runPinnedElsewhereLine = "When the account a task is pinned to can't run, let it run on another account. Providers you've blocked stay out either way."
}

extension View {
    /// The web's amber notice: the line in a tinted, rounded box.
    func orbitAmberNotice() -> some View {
        padding(.horizontal, 10).padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.orange.opacity(0.12), in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row))
    }
}

#endif
