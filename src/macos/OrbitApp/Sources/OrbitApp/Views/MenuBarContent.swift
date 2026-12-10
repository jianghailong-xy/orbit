import SwiftUI
import AppKit
import OrbitKit

/// The Mission Control dropdown shown from the menu-bar item: glanceable agent pulse (need you /
/// running / queued), local Mac runner controls, and quick app launch. Sessions themselves live in
/// the main window (`⌥Space`) rather than as a truncated list here.
struct MenuBarContent: View {
    @Environment(AppModel.self) private var model
    @Environment(\.dismiss) private var dismiss
    var runnerSnapshotOverride: MenuBarRunnerSnapshot? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            if !model.signedIn {
                signedOutContent
            } else {
                signedInContent
            }

            insetDivider
                .padding(.vertical, 6)

            // Native menu-item-style Quit row: full-width subtle hover pill with trailing ⌘Q hint.
            Button { NSApp.terminate(nil) } label: {
                MenuActionLabel(title: "Quit Orbitd", shortcut: "⌘Q")
            }
            .buttonStyle(MenuRowButtonStyle())
        }
        .padding(.horizontal, 8)
        .padding(.top, 12)
        .padding(.bottom, 8)
        .frame(width: 308)
    }

    // MARK: - Signed out

    private var signedOutContent: some View {
        VStack(alignment: .leading, spacing: 10) {
            brandHeader(host: nil)

            VStack(alignment: .leading, spacing: 10) {
                Text("Sign in to monitor your agents and control this Mac's runner.")
                    .font(.system(size: 12))
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)

                Button { summonOrbit() } label: {
                    Text("Open Orbitd")
                        .font(.system(size: 12, weight: .semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(MenuCardActionButtonStyle(prominent: true))
            }
            .padding(11)
            .background(MenuBarPalette.cardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(OrbitTokens.Menu.border, lineWidth: 0.5)
            )
            .padding(.horizontal, 4)
        }
    }

    // MARK: - Signed in (Mission Control Card)

    private var signedInContent: some View {
        let summary = model.menuSummary
        return VStack(alignment: .leading, spacing: 0) {
            brandHeader(host: instanceHost)
                .padding(.bottom, 10)

            HStack(spacing: 8) {
                attentionTile(needsYou: summary.needsYou)
                runningTile(running: summary.running, queued: summary.queued)
            }
            .padding(.horizontal, 4)

            if let override = runnerSnapshotOverride {
                RunnerTrayCard(snapshot: override, busy: false, onStart: {}, onStop: {}, onRestart: {}, onManage: {})
                    .padding(.top, 10)
                    .padding(.horizontal, 4)
            } else if let control = model.runnerControl {
                RunnerTraySection(control: control)
                    .padding(.top, 10)
                    .padding(.horizontal, 4)
            }

            insetDivider
                .padding(.top, 10)
                .padding(.bottom, 6)

            VStack(alignment: .leading, spacing: 2) {
                Button { summonOrbit() } label: {
                    MenuActionLabel(title: "Open Orbitd", shortcut: "⌥Space")
                }
                .buttonStyle(MenuRowButtonStyle())

                Button { openNewSession() } label: {
                    MenuActionLabel(title: "New Session…", shortcut: "⌘N")
                }
                .buttonStyle(MenuRowButtonStyle())
                .disabled(model.newSessionTarget == nil)

                Button { openSearch() } label: {
                    MenuActionLabel(title: "Search Sessions…", shortcut: "⌘K")
                }
                .buttonStyle(MenuRowButtonStyle())
            }
        }
    }

    private func brandHeader(host: String?) -> some View {
        HStack(spacing: 7) {
            OrbitBrandMark(size: 18)
            Text("Orbitd")
                .font(.system(size: 14, weight: .semibold))
                .foregroundStyle(OrbitTokens.Palette.text1)
            Spacer(minLength: 8)
            if let host, !host.isEmpty {
                Text(host)
                    .font(.system(size: 11))
                    .foregroundStyle(OrbitTokens.Palette.text3)
                    .lineLimit(1)
                    .truncationMode(.middle)
            }
        }
        .padding(.horizontal, 6)
    }

    private func attentionTile(needsYou: Int) -> some View {
        let waiting = needsYou > 0
        return Button {
            if waiting {
                openOldestNeedsYou()
            } else {
                summonOrbit()
            }
        } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 5) {
                    if waiting {
                        Circle()
                            .fill(OrbitTokens.Palette.warningSolid)
                            .frame(width: 7, height: 7)
                        Text("Need you")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(OrbitTokens.Menu.warningFg)
                        Spacer(minLength: 4)
                        Image(systemName: "arrow.up.right")
                            .font(.system(size: 9.5, weight: .semibold))
                            .foregroundStyle(OrbitTokens.Menu.warningFg.opacity(0.85))
                    } else {
                        Image(systemName: "checkmark")
                            .font(.system(size: 9.5, weight: .bold))
                            .foregroundStyle(OrbitTokens.Menu.successFg)
                        Text("All clear")
                            .font(.system(size: 11, weight: .semibold))
                            .foregroundStyle(OrbitTokens.Menu.successFg)
                        Spacer(minLength: 0)
                    }
                }

                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("\(needsYou)")
                        .font(.system(size: 22, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(waiting ? OrbitTokens.Menu.warningFg : OrbitTokens.Palette.text1)
                    Text(waiting ? "Jump to oldest" : "waiting on you")
                        .font(.system(size: 10.5))
                        .foregroundStyle(waiting ? OrbitTokens.Menu.warningFg.opacity(0.82) : OrbitTokens.Palette.text3)
                        .lineLimit(1)
                }
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 68, alignment: .leading)
        }
        .buttonStyle(
            MissionTileButtonStyle(
                fill: waiting ? MenuBarPalette.warningTint : MenuBarPalette.successTint,
                hoverFill: waiting ? MenuBarPalette.warningTintHover : MenuBarPalette.successTintHover,
                border: waiting ? MenuBarPalette.warningBorder : OrbitTokens.Menu.border
            )
        )
        .accessibilityLabel(waiting ? "\(needsYou) need you, jump to oldest" : "All clear, 0 waiting on you")
    }

    private func runningTile(running: Int, queued: Int) -> some View {
        let active = running > 0
        return Button { summonOrbit() } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 5) {
                    if active {
                        SpinnerGlyph(color: OrbitTokens.Palette.brand, size: 11)
                    } else {
                        Circle()
                            .fill(OrbitTokens.Palette.dotIdle)
                            .frame(width: 7, height: 7)
                    }
                    Text("Running")
                        .font(.system(size: 11, weight: .semibold))
                        .foregroundStyle(active ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                    Spacer(minLength: 0)
                }

                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Text("\(running)")
                        .font(.system(size: 22, weight: .bold))
                        .monospacedDigit()
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    if queued > 0 {
                        Text("· \(queued) queued")
                            .font(.system(size: 10.5))
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .lineLimit(1)
                    } else if !active {
                        Text("idle")
                            .font(.system(size: 10.5))
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .lineLimit(1)
                    }
                }
            }
            .padding(.horizontal, 11)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, minHeight: 68, alignment: .leading)
        }
        .buttonStyle(
            MissionTileButtonStyle(
                fill: active ? MenuBarPalette.brandTint : MenuBarPalette.cardBg,
                hoverFill: active ? MenuBarPalette.brandTintHover : MenuBarPalette.cardHoverBg,
                border: active ? MenuBarPalette.brandBorder : OrbitTokens.Menu.border
            )
        )
        .accessibilityLabel("\(running) running, \(queued) queued")
    }

    private var insetDivider: some View {
        Rectangle()
            .fill(OrbitTokens.Menu.separator)
            .frame(height: 1)
            .padding(.horizontal, 6)
    }

    private var instanceHost: String? {
        if let host = model.baseURL?.host, !host.isEmpty { return host }
        let trimmed = model.instanceField.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    // MARK: - Actions

    private func openOldestNeedsYou() {
        if let banner = NeedsYouLogic.banner(waiting: model.needsYouSessions) {
            if let item = banner.ownerItem {
                model.openNeedsYouItem(banner.target, item)
            } else {
                model.openNeedsYouSession(banner.target)
            }
        } else if let first = model.menuSummary.items.first {
            model.route(to: first.route)
        }
        summonOrbit()
    }

    private func openNewSession() {
        model.newSessionInCurrentAgent()
        summonOrbit()
    }

    private func openSearch() {
        model.searchOpen = true
        summonOrbit()
    }

    private func summonOrbit() {
        dismiss()
        NSApp.activate(ignoringOtherApps: true)
        if let main = NSApp.windows.first(where: { $0.canBecomeMain && !($0 is NSPanel) }) {
            main.deminiaturize(nil)
            main.makeKeyAndOrderFront(nil)
        }
    }
}

// MARK: - Reusable Row Label & Styles

private struct MenuActionLabel: View {
    let title: String
    let shortcut: String
    @Environment(\.isEnabled) private var isEnabled

    var body: some View {
        HStack(spacing: 8) {
            Text(title)
                .font(.system(size: 12.5))
            Spacer(minLength: 12)
            Text(shortcut)
                .font(.system(size: 11.5))
                .foregroundStyle(isEnabled ? OrbitTokens.Palette.text3 : OrbitTokens.Menu.disabledFg)
        }
    }
}

/// A soft native-menu row aligned with `OrbitTokens.Menu`: transparent at rest, subtle translucent
/// hover pill under the pointer, crisp primary text in light and dark appearances.
struct MenuRowButtonStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View {
        Row(configuration: configuration)
    }

    private struct Row: View {
        let configuration: Configuration
        @Environment(\.isEnabled) private var isEnabled
        @State private var hovering = false

        var body: some View {
            configuration.label
                .padding(.horizontal, 8)
                .padding(.vertical, 6)
                .frame(maxWidth: .infinity, alignment: .leading)
                .foregroundStyle(isEnabled ? OrbitTokens.Palette.text1 : OrbitTokens.Menu.disabledFg)
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(hovering && isEnabled ? OrbitTokens.Menu.itemHoverBg : .clear)
                )
                .contentShape(RoundedRectangle(cornerRadius: 8, style: .continuous))
                .opacity(configuration.isPressed && isEnabled ? 0.72 : 1)
                .onHover { hovering = $0 }
        }
    }
}

private struct MissionTileButtonStyle: ButtonStyle {
    let fill: Color
    let hoverFill: Color
    let border: Color

    func makeBody(configuration: Configuration) -> some View {
        Tile(configuration: configuration, fill: fill, hoverFill: hoverFill, border: border)
    }

    private struct Tile: View {
        let configuration: Configuration
        let fill: Color
        let hoverFill: Color
        let border: Color
        @State private var hovering = false

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: 12, style: .continuous)
            configuration.label
                .background(hovering ? hoverFill : fill, in: shape)
                .overlay(shape.strokeBorder(border, lineWidth: 0.7))
                .contentShape(shape)
                .opacity(configuration.isPressed ? 0.82 : 1)
                .onHover { hovering = $0 }
        }
    }
}

private struct MenuCardActionButtonStyle: ButtonStyle {
    var prominent = false

    func makeBody(configuration: Configuration) -> some View {
        Pill(configuration: configuration, prominent: prominent)
    }

    private struct Pill: View {
        let configuration: Configuration
        let prominent: Bool
        @Environment(\.isEnabled) private var isEnabled
        @State private var hovering = false

        var body: some View {
            let shape = RoundedRectangle(cornerRadius: 7, style: .continuous)
            configuration.label
                .foregroundStyle(
                    prominent ? Color.white
                              : (isEnabled ? OrbitTokens.Palette.text1 : OrbitTokens.Menu.disabledFg)
                )
                .background(backgroundColor, in: shape)
                .overlay(
                    shape.strokeBorder(prominent ? Color.clear : MenuBarPalette.buttonBorder, lineWidth: 0.6)
                )
                .contentShape(shape)
                .opacity(configuration.isPressed && isEnabled ? 0.75 : (isEnabled ? 1 : 0.6))
                .onHover { hovering = $0 }
        }

        private var backgroundColor: Color {
            if prominent {
                return hovering && isEnabled ? OrbitTokens.Palette.brandStrong : OrbitTokens.Palette.brand
            }
            return hovering && isEnabled ? MenuBarPalette.buttonHoverBg : MenuBarPalette.buttonBg
        }
    }
}

// MARK: - Local Runner Card

/// Pure presentation snapshot for the local-runner card so `MenuBarContent` and macOS snapshot
/// tests render the exact same card without invoking `launchctl`.
struct MenuBarRunnerSnapshot {
    let hasLocalRunner: Bool
    let name: String
    let serviceInstalled: Bool
    let running: Bool
    let installing: Bool
    let tooltip: String
    var stageText: String? = nil
}

/// The local-Mac card in the Mission Control popover: status + context-aware controls (Restart and
/// Stop while connected; one-click Connect this Mac / Start when off or stopped — using this Mac's
/// default name and automatically suffixing on any name conflict) plus Manage › for logs and
/// settings. Refreshes its launchd/server state each time the menu opens.
private struct RunnerTraySection: View {
    let control: RunnerControl
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow
    @Environment(\.dismiss) private var dismiss
    @State private var actionBusy = false

    var body: some View {
        RunnerTrayCard(
            snapshot: MenuBarRunnerSnapshot(
                hasLocalRunner: control.hasLocalRunner,
                name: control.config?.name ?? control.defaultRunnerName,
                serviceInstalled: control.serviceInstalled,
                running: control.status.running,
                installing: control.isStarting,
                tooltip: LocalRunnerStatus.line(hasConfig: control.hasLocalRunner,
                                                installed: control.serviceInstalled,
                                                status: control.status),
                stageText: control.enrollStage
            ),
            busy: actionBusy,
            onStart: {
                runAction {
                    await control.start()
                    if control.installError != nil || (control.message != nil && !control.status.running) {
                        openManager()
                    }
                }
            },
            onStop: { runAction { await control.stop() } },
            onRestart: { runAction { await control.restart() } },
            onManage: openManager
        )
        .task { await control.refresh() }
    }

    private func runAction(_ work: @escaping () async -> Void) {
        guard !actionBusy else { return }
        actionBusy = true
        Task {
            await work()
            actionBusy = false
        }
    }

    private func openManager() {
        dismiss()
        model.openSettings(page: .thisMac)
        NSApp.activate(ignoringOtherApps: true)
        if let main = NSApp.windows.first(where: { $0.canBecomeMain && !($0 is NSPanel) }) {
            main.deminiaturize(nil)
            main.makeKeyAndOrderFront(nil)
        } else {
            openWindow(id: OrbitApp.runnerWindowID)
        }
    }
}

private struct RunnerTrayCard: View {
    let snapshot: MenuBarRunnerSnapshot
    let busy: Bool
    let onStart: () -> Void
    let onStop: () -> Void
    let onRestart: () -> Void
    let onManage: () -> Void
    @State private var hoveringManage = false

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 7) {
                statusDot
                Text(snapshot.name)
                    .font(.system(size: 12.5, weight: .semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                Text(statusWord)
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(statusColor)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Button(action: onManage) {
                    HStack(spacing: 2) {
                        Text("Manage")
                        Image(systemName: "chevron.right")
                            .font(.system(size: 9, weight: .semibold))
                    }
                    .font(.system(size: 11, weight: .medium))
                    .foregroundStyle(hoveringManage ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text2)
                }
                .buttonStyle(.plain)
                .onHover { hoveringManage = $0 }
            }
            .help(snapshot.tooltip)

            if snapshot.hasLocalRunner && snapshot.running {
                HStack(spacing: 6) {
                    Button(action: onRestart) {
                        Label("Restart", systemImage: "arrow.clockwise")
                            .font(.system(size: 11.5, weight: .medium))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 5)
                    }
                    .buttonStyle(MenuCardActionButtonStyle())
                    .disabled(busy)

                    Button(action: onStop) {
                        Label("Stop", systemImage: "stop.fill")
                            .font(.system(size: 11.5, weight: .medium))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 5)
                    }
                    .buttonStyle(MenuCardActionButtonStyle())
                    .disabled(busy)
                }
            } else {
                VStack(alignment: .leading, spacing: 5) {
                    Button(action: onStart) {
                        HStack(spacing: 5) {
                            if snapshot.installing || busy {
                                ProgressView().controlSize(.mini)
                            } else {
                                Image(systemName: snapshot.hasLocalRunner ? "play.fill" : "power")
                                    .font(.system(size: 10))
                            }
                            Text(primaryActionLabel)
                                .font(.system(size: 11.5, weight: .semibold))
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 5.5)
                    }
                    .buttonStyle(MenuCardActionButtonStyle(prominent: true))
                    .disabled(snapshot.installing || busy)

                    if snapshot.installing, let stage = snapshot.stageText, !stage.isEmpty {
                        Text(stage)
                            .font(.caption2)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .lineLimit(1)
                    }
                }
            }
        }
        .padding(.horizontal, 11)
        .padding(.vertical, 10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(MenuBarPalette.cardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(OrbitTokens.Menu.border, lineWidth: 0.6)
        )
    }

    private var statusDot: some View {
        ZStack {
            if snapshot.running {
                Circle()
                    .fill(OrbitTokens.Palette.successSolid.opacity(0.22))
                    .frame(width: 12, height: 12)
            }
            Circle()
                .fill(snapshot.running ? OrbitTokens.Palette.successSolid : OrbitTokens.Palette.dotIdle)
                .frame(width: 7, height: 7)
        }
        .frame(width: 12, height: 12)
    }

    private var primaryActionLabel: String {
        if snapshot.installing {
            return snapshot.hasLocalRunner ? "Starting…" : "Connecting…"
        }
        return snapshot.hasLocalRunner ? "Start" : "Connect this Mac"
    }

    private var statusWord: String {
        if snapshot.installing { return snapshot.hasLocalRunner ? "Starting…" : "Connecting…" }
        if snapshot.running { return "Connected" }
        if !snapshot.hasLocalRunner { return "Off" }
        return snapshot.serviceInstalled ? "Stopped" : "Not installed"
    }

    private var statusColor: Color {
        if snapshot.installing { return Color.accentColor }
        return snapshot.running ? OrbitTokens.Menu.successFg : OrbitTokens.Palette.text3
    }
}

// MARK: - Preconverted Dynamic Palette

/// Static dynamic tokens for `MenuBarContent` so `Color(light:dark:)` converts its `NSColor` once
/// at init rather than reallocating per render pass.
private enum MenuBarPalette {
    static let cardBg = Color(
        light: OrbitTokens.Palette.bgSunken,
        dark: Color.white.opacity(0.055)
    )
    static let cardHoverBg = Color(
        light: OrbitTokens.Palette.fillMuted,
        dark: Color.white.opacity(0.09)
    )
    static let buttonBg = Color(
        light: .white,
        dark: Color.white.opacity(0.08)
    )
    static let buttonHoverBg = Color(
        light: OrbitTokens.Palette.bgHover,
        dark: Color.white.opacity(0.13)
    )
    static let buttonBorder = Color(
        light: Color(red: 17 / 255, green: 42 / 255, blue: 80 / 255, opacity: 0.11),
        dark: Color.white.opacity(0.11)
    )
    static let warningTint = Color(
        light: Color(red: 250 / 255, green: 140 / 255, blue: 22 / 255, opacity: 0.10),
        dark: Color(red: 224 / 255, green: 144 / 255, blue: 43 / 255, opacity: 0.16)
    )
    static let warningTintHover = Color(
        light: Color(red: 250 / 255, green: 140 / 255, blue: 22 / 255, opacity: 0.16),
        dark: Color(red: 224 / 255, green: 144 / 255, blue: 43 / 255, opacity: 0.23)
    )
    static let warningBorder = Color(
        light: Color(red: 250 / 255, green: 140 / 255, blue: 22 / 255, opacity: 0.22),
        dark: Color(red: 224 / 255, green: 144 / 255, blue: 43 / 255, opacity: 0.28)
    )
    static let successTint = Color(
        light: Color(red: 46 / 255, green: 161 / 255, blue: 33 / 255, opacity: 0.08),
        dark: Color(red: 63 / 255, green: 180 / 255, blue: 91 / 255, opacity: 0.14)
    )
    static let successTintHover = Color(
        light: Color(red: 46 / 255, green: 161 / 255, blue: 33 / 255, opacity: 0.14),
        dark: Color(red: 63 / 255, green: 180 / 255, blue: 91 / 255, opacity: 0.21)
    )
    static let brandTint = Color(
        light: Color(red: 51 / 255, green: 112 / 255, blue: 255 / 255, opacity: 0.08),
        dark: Color(red: 91 / 255, green: 140 / 255, blue: 255 / 255, opacity: 0.15)
    )
    static let brandTintHover = Color(
        light: Color(red: 51 / 255, green: 112 / 255, blue: 255 / 255, opacity: 0.13),
        dark: Color(red: 91 / 255, green: 140 / 255, blue: 255 / 255, opacity: 0.22)
    )
    static let brandBorder = Color(
        light: Color(red: 51 / 255, green: 112 / 255, blue: 255 / 255, opacity: 0.18),
        dark: Color(red: 91 / 255, green: 140 / 255, blue: 255 / 255, opacity: 0.26)
    )
}
