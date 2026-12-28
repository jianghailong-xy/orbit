#if os(iOS)
import SwiftUI
import OrbitKit

/// Settings → GitHub (docs/github-workspace-design.md §8, board 02), the iOS port of web's
/// `GithubIntegrationPage`: the account's GitHub connection, where Orbit's app is installed, and
/// the workspaces cloned from GitHub with the credential each uses. macOS draws its own card page
/// in `SettingsMacGithubPage`. The words are `GithubCopy`'s.
struct GithubSettingsSections: View {
    @Environment(AppModel.self) private var model
    @Environment(\.openURL) private var openURL
    @Environment(\.scenePhase) private var scenePhase
    @Environment(\.l10n) private var l10n

    @State private var connecting = false
    @State private var disconnecting = false
    @State private var confirmingDisconnect = false
    /// A sign-in was opened from here: the connection's arrival is said once, as the web's callback page says it.
    @State private var awaitingConnect = false

    var body: some View {
        Group {
            if let view = model.github {
                sections(view)
            } else if let why = model.githubLoadError {
                Section {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(GithubCopy.loadFailed(l10n)).foregroundStyle(Color.red)
                        Text(why).font(.orbitLabel).foregroundStyle(.secondary)
                    }
                    Button(GithubCopy.retry(l10n)) { Task { await model.loadGithub() } }
                } header: {
                    Text(GithubCopy.title(l10n))
                }
            } else {
                Section {
                    ProgressView().frame(maxWidth: .infinity)
                } header: {
                    Text(GithubCopy.title(l10n))
                }
            }
        }
        .task { await model.loadGithub() }
        // Back from GitHub's sign-in in the browser: what it changed is read again.
        .onChange(of: scenePhase) { _, phase in
            if phase == .active { Task { await model.loadGithub() } }
        }
        .onChange(of: model.github?.usable) { _, usable in
            guard awaitingConnect, usable == true else { return }
            awaitingConnect = false
            model.showToast(GithubCopy.connectedToast(l10n))
        }
    }

    @ViewBuilder private func sections(_ view: GithubIntegration) -> some View {
        Section {
            if !view.available {
                Label(GithubCopy.notSetUp(l10n), systemImage: "exclamationmark.triangle.fill")
                    .foregroundStyle(SetupInk.warn)
            }
            if view.connected {
                connectedAccount(view)
            } else {
                Text(GithubCopy.connectLead(l10n))
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if view.available { connectButton(GithubCopy.connect(l10n)) }
            }
        } header: {
            HStack {
                Text(GithubCopy.account(l10n))
                Spacer()
                if view.connected {
                    Text(view.needsReconnect ? GithubCopy.badgeSignInAgain(l10n) : GithubCopy.badgeConnected(l10n))
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(view.needsReconnect ? SetupInk.warn : SetupInk.found)
                        .padding(.horizontal, 6)
                        .padding(.vertical, 2)
                        .background((view.needsReconnect ? SetupInk.warn : SetupInk.found).opacity(0.12), in: Capsule())
                }
            }
        } footer: {
            Text(GithubCopy.rowHint(l10n))
        }
        .orbitConfirmation(GithubCopy.disconnectTitle(l10n), isPresented: $confirmingDisconnect) {
            Button(GithubCopy.disconnect(l10n), role: .destructive) { disconnect() }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(view.workspaceCount > 0 ? GithubCopy.disconnectWarning(workspaceCount: view.workspaceCount, l10n: l10n)
                 : GithubCopy.disconnectNoWorkspaces(l10n))
        }

        if view.usable {
            Section {
                if let installations = view.installations {
                    ForEach(installations) { installation in
                        VStack(alignment: .leading, spacing: 2) {
                            HStack {
                                Text(installation.account).fontWeight(.medium)
                                Spacer()
                                if let url = GithubCopy.installationSettingsURL(installation) {
                                    externalLink(GithubCopy.configureOnGithub(l10n), url)
                                }
                            }
                            Text(GithubCopy.installationText(installation, l10n: l10n))
                                .font(.orbitLabel)
                                .foregroundStyle(.secondary)
                        }
                    }
                    if let url = view.installUrl.flatMap(URL.init(string:)) {
                        externalLink(installations.isEmpty ? GithubCopy.installOnGithub(l10n) : GithubCopy.installOnAnother(l10n), url)
                    }
                } else {
                    Text(GithubCopy.noAnswer(l10n)).foregroundStyle(.secondary)
                }
            } header: {
                Text(GithubCopy.installedWhere(l10n))
            }
        }

        if let workspaces = view.workspaces, !workspaces.isEmpty {
            Section {
                ForEach(workspaces) { workspace in
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 4) {
                            Text(workspace.name).fontWeight(.semibold)
                            if let machine = workspace.machine {
                                Text(GithubCopy.onMachine(machine, l10n: l10n)).foregroundStyle(.secondary)
                            }
                        }
                        if let repository = workspace.repository {
                            Text(repository).font(.orbitLabel).foregroundStyle(.secondary)
                        }
                        Text(GithubCopy.credentialText(credential: workspace.credential, cloneState: workspace.cloneState, l10n: l10n))
                            .font(.orbitLabel)
                            .foregroundStyle(.secondary)
                    }
                }
            } header: {
                Text(GithubCopy.workspacesFromGithub(l10n))
            }
        }
    }

    @ViewBuilder private func connectedAccount(_ view: GithubIntegration) -> some View {
        HStack(spacing: 10) {
            Text(verbatim: String((view.login ?? "?").prefix(1)).uppercased())
                .font(.headline)
                .frame(width: 34, height: 34)
                .background(Color.secondary.opacity(0.15), in: Circle())
                .accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text(verbatim: "@\(view.login ?? "")").fontWeight(.semibold)
                Text(view.needsReconnect ? GithubCopy.needsSignInAgain(login: view.login ?? "", l10n: l10n)
                     : GithubCopy.connectedSince(view.connectedAt, l10n: l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(view.needsReconnect ? SetupInk.warn : Color.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
        if view.needsReconnect, view.available { connectButton(GithubCopy.reconnect(l10n)) }
        Button(role: .destructive) { confirmingDisconnect = true } label: {
            HStack(spacing: 6) {
                Text(GithubCopy.disconnect(l10n))
                if disconnecting { ProgressView().controlSize(.small) }
            }
        }
        .disabled(disconnecting)
    }

    private func connectButton(_ title: String) -> some View {
        Button {
            connecting = true
            Task {
                do {
                    openURL(try await model.githubSignInURL())
                    awaitingConnect = true
                } catch {
                    model.showToast(GithubCopy.connectFailed(l10n), detail: APIClient.failureReason(error), tone: .error)
                }
                connecting = false
            }
        } label: {
            HStack(spacing: 6) {
                GithubMark()
                Text(title)
                if connecting { ProgressView().controlSize(.small) }
            }
        }
        .disabled(connecting)
    }

    private func externalLink(_ title: String, _ url: URL) -> some View {
        Link(destination: url) {
            HStack(spacing: 3) {
                Text(title)
                Image(systemName: "arrow.up.right.square")
            }
        }
        .font(.orbitLabel)
    }

    private func disconnect() {
        disconnecting = true
        Task {
            if let why = await model.disconnectGithub() {
                model.showToast(GithubCopy.disconnectFailed(l10n), detail: why, tone: .error)
            } else {
                model.showToast(GithubCopy.disconnectedToast(l10n))
            }
            disconnecting = false
        }
    }
}

/// Settings → GitHub as a page of the iOS sheet.
struct GithubSettingsPage: View {
    @Environment(\.l10n) private var l10n

    var body: some View {
        Form { GithubSettingsSections() }
            .navigationTitle(GithubCopy.title(l10n))
    }
}
#endif
