import SwiftUI
import AppKit
import OrbitKit

/// The Mission Control dropdown shown from the menu-bar item: glanceable agent pulse (need you /
/// running / queued), local Mac runner controls, and quick app launch. Sessions themselves live in
/// the main window (`⌥Space`) rather than as a truncated list here.
struct MenuBarContent: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.openWindow) private var openWindow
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
                MenuActionLabel(title: l10n.t(OrbitL10n.Common.quitOrbitd), shortcut: "⌘Q")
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
                Text(l10n.t(OrbitL10n.Common.menuBarSignedOutHint))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .fixedSize(horizontal: false, vertical: true)

                Button { summonOrbit() } label: {
                    Text(l10n.t(OrbitL10n.Common.openOrbitd))
                        .font(.orbitLabel.weight(.semibold))
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 6)
                }
                .buttonStyle(MenuCardActionButtonStyle(prominent: true))
            }
            .padding(11)
            .background(MenuBarPalette.cardBg, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(
                RoundedRectangle(cornerRadius: 12, style: .continuous)
                    .strokeBorder(MenuBarPalette.cardBorder, lineWidth: 0.7)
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
                    MenuActionLabel(title: l10n.t(OrbitL10n.Common.openOrbitd), shortcut: "⌥Space")
                }
                .buttonStyle(MenuRowButtonStyle())

                Button { openNewSession() } label: {
                    MenuActionLabel(title: l10n.t(OrbitL10n.Macos.newSession) + "…", shortcut: "⌘N")
                }
                .buttonStyle(MenuRowButtonStyle())
                .disabled(model.newSessionTarget == nil)

                Button { openSearch() } label: {
                    MenuActionLabel(title: l10n.t(OrbitL10n.Macos.searchSessions), shortcut: "⌘K")
                }
                .buttonStyle(MenuRowButtonStyle())
            }
        }
    }

    private func brandHeader(host: String?) -> some View {
        HStack(spacing: 7) {
            OrbitBrandMark(size: 18)
            Text("Orbitd")
                .font(.orbitProse.weight(.semibold))
                .foregroundStyle(.primary)
            Spacer(minLength: 8)
            if let host, !host.isEmpty {
                Text(host)
                    .font(.orbitBadge)
                    .foregroundStyle(.secondary)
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
                        Text(l10n.t(OrbitL10n.Common.menuBarNeedYou))
                            .font(.orbitBadge.weight(.semibold))
                            .foregroundStyle(MenuBarPalette.warningFg)
                        Spacer(minLength: 4)
                        Image(systemName: "arrow.up.right")
                            .font(.orbitMicroBadge.weight(.semibold))
                            .foregroundStyle(MenuBarPalette.warningFg.opacity(0.85))
                    } else {
                        Image(systemName: "checkmark")
                            .font(.orbitMicroBadge.weight(.bold))
                            .foregroundStyle(MenuBarPalette.successFg)
                        Text(l10n.t(OrbitL10n.Common.menuBarAllClear))
                            .font(.orbitBadge.weight(.semibold))
                            .foregroundStyle(MenuBarPalette.successFg)
                        Spacer(minLength: 0)
                    }
                }

                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text("\(needsYou)")
                        .font(.orbitCountFigure)
                        .monospacedDigit()
                        .foregroundStyle(waiting ? AnyShapeStyle(MenuBarPalette.warningFg) : AnyShapeStyle(.primary))
                    Text(waiting ? l10n.t(OrbitL10n.Common.menuBarJumpToOldest) : l10n.t(OrbitL10n.Common.menuBarWaitingOnYou))
                        .font(.orbitSectionLabel)
                        .foregroundStyle(waiting ? AnyShapeStyle(MenuBarPalette.warningFg.opacity(0.84)) : AnyShapeStyle(.secondary))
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
                border: waiting ? MenuBarPalette.warningBorder : MenuBarPalette.successBorder
            )
        )
        .accessibilityLabel(waiting ? l10n.t(OrbitL10n.Common.menuBarNeedYouA11y, ["count": .number(needsYou)]) : l10n.t(OrbitL10n.Common.menuBarAllClearA11y))
    }

    private func runningTile(running: Int, queued: Int) -> some View {
        let active = running > 0
        return Button { summonOrbit() } label: {
            VStack(alignment: .leading, spacing: 8) {
                HStack(spacing: 5) {
                    if active {
                        SpinnerGlyph(color: MenuBarPalette.brandFg, size: 11)
                    } else {
                        Circle()
                            .fill(MenuBarPalette.idleDot)
                            .frame(width: 7, height: 7)
                    }
                    Text(l10n.t(OrbitL10n.Common.running))
                        .font(.orbitBadge.weight(.semibold))
                        .foregroundStyle(active ? AnyShapeStyle(MenuBarPalette.brandFg) : AnyShapeStyle(.secondary))
                    Spacer(minLength: 0)
                }

                HStack(alignment: .firstTextBaseline, spacing: 5) {
                    Text("\(running)")
                        .font(.orbitCountFigure)
                        .monospacedDigit()
                        .foregroundStyle(.primary)
                    if queued > 0 {
                        Text(l10n.t(OrbitL10n.Common.menuBarQueuedCount, ["count": .number(queued)]))
                            .font(.orbitSectionLabel)
                            .foregroundStyle(.secondary)
                            .lineLimit(1)
                    } else if !active {
                        Text(l10n.t(OrbitL10n.Common.menuBarIdle))
                            .font(.orbitSectionLabel)
                            .foregroundStyle(.secondary)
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
                border: active ? MenuBarPalette.brandBorder : MenuBarPalette.cardBorder
            )
        )
        .accessibilityLabel(l10n.t(OrbitL10n.Common.menuBarRunningA11y, ["running": .number(running), "queued": .number(queued)]))
    }

    private var insetDivider: some View {
        Rectangle()
            .fill(MenuBarPalette.separator)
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
        if let main = NSApp.windows.first(where: { ($0.isVisible || $0.isMiniaturized) && OrbitApp.isMainWindow($0) }) {
            main.deminiaturize(nil)
            main.makeKeyAndOrderFront(nil)
        } else {
            openWindow(id: OrbitApp.mainWindowID)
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
                .font(.orbitNote)
            Spacer(minLength: 12)
            Text(shortcut)
                .font(.orbitFine)
                .foregroundStyle(isEnabled ? AnyShapeStyle(.secondary) : AnyShapeStyle(MenuBarPalette.disabledFg))
        }
    }
}

/// A soft native-menu row for translucent macOS popover glass: transparent at rest, subtle
/// translucent hover pill under the pointer, vibrant primary text in light and dark appearances.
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
                .foregroundStyle(isEnabled ? AnyShapeStyle(.primary) : AnyShapeStyle(MenuBarPalette.disabledFg))
                .background(
                    RoundedRectangle(cornerRadius: 8, style: .continuous)
                        .fill(hovering && isEnabled ? MenuBarPalette.rowHoverBg : .clear)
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
                    prominent ? AnyShapeStyle(Color.white)
                              : (isEnabled ? AnyShapeStyle(.primary) : AnyShapeStyle(MenuBarPalette.disabledFg))
                )
                .background(backgroundColor, in: shape)
                .overlay(
                    shape.strokeBorder(prominent ? Color.clear : MenuBarPalette.buttonBorder, lineWidth: 0.7)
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
/// settings. Refreshes its local config and launchd state off-main each time the menu opens without
/// reading `runner.log` or hitting the server.
private struct RunnerTraySection: View {
    @Environment(\.l10n) private var l10n
    let control: RunnerControl
    @Environment(AppModel.self) private var model
    @Environment(\.openWindow) private var openWindow
    @Environment(\.dismiss) private var dismiss
    @State private var actionBusy = false

    var body: some View {
        RunnerTrayCard(
            snapshot: MenuBarRunnerSnapshot(
                hasLocalRunner: control.hasLocalRunner,
                name: control.resolvedDisplayName(in: model.runners?.runners ?? []),
                serviceInstalled: control.serviceInstalled,
                running: control.status.running,
                installing: control.isStarting,
                tooltip: LocalRunnerStatus.line(hasConfig: control.hasLocalRunner,
                                                installed: control.serviceInstalled,
                                                status: control.status, l10n: l10n),
                stageText: control.enrollStage
            ),
            busy: actionBusy,
            mayConnect: model.accounts.manages,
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
        .task { await control.refreshTrayStatus() }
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
        if let main = NSApp.windows.first(where: { ($0.isVisible || $0.isMiniaturized) && OrbitApp.isMainWindow($0) }) {
            main.deminiaturize(nil)
            main.makeKeyAndOrderFront(nil)
        } else {
            openWindow(id: OrbitApp.runnerWindowID)
        }
    }
}

private struct RunnerTrayCard: View {
    @Environment(\.l10n) private var l10n
    let snapshot: MenuBarRunnerSnapshot
    let busy: Bool
    /// Connecting this Mac adds a machine to the account, which in a team is an owner's or admin's to do.
    var mayConnect = true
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
                    .font(.orbitNote.weight(.semibold))
                    .foregroundStyle(.primary)
                    .lineLimit(1)
                Text(statusWord)
                    .font(.orbitBadge.weight(.medium))
                    .foregroundStyle(statusStyle)
                    .lineLimit(1)
                Spacer(minLength: 4)
                Button(action: onManage) {
                    HStack(spacing: 2) {
                        Text(l10n.t(OrbitL10n.Common.menuBarManage))
                        Image(systemName: "chevron.right")
                            .font(.orbitMicro.weight(.semibold))
                    }
                    .font(.orbitBadge.weight(.medium))
                    .foregroundStyle(hoveringManage ? AnyShapeStyle(.primary) : AnyShapeStyle(.secondary))
                }
                .buttonStyle(.plain)
                .onHover { hoveringManage = $0 }
            }
            .help(snapshot.tooltip)

            if snapshot.hasLocalRunner && snapshot.running {
                HStack(spacing: 6) {
                    Button(action: onRestart) {
                        Label(l10n.t(OrbitL10n.Common.menuBarRestart), systemImage: "arrow.clockwise")
                            .font(.orbitFine.weight(.medium))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 5)
                    }
                    .buttonStyle(MenuCardActionButtonStyle())
                    .disabled(busy)

                    Button(action: onStop) {
                        Label(l10n.t(OrbitL10n.Common.menuBarStop), systemImage: "stop.fill")
                            .font(.orbitFine.weight(.medium))
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 5)
                    }
                    .buttonStyle(MenuCardActionButtonStyle())
                    .disabled(busy)
                }
            } else if snapshot.hasLocalRunner || mayConnect {
                VStack(alignment: .leading, spacing: 5) {
                    Button(action: onStart) {
                        HStack(spacing: 5) {
                            if snapshot.installing || busy {
                                ProgressView().controlSize(.mini)
                            } else {
                                Image(systemName: snapshot.hasLocalRunner ? "play.fill" : "power")
                                    .font(.orbitMicroLabel)
                            }
                            Text(primaryActionLabel)
                                .font(.orbitFine.weight(.semibold))
                        }
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 5.5)
                    }
                    .buttonStyle(MenuCardActionButtonStyle(prominent: true))
                    .disabled(snapshot.installing || busy)

                    if snapshot.installing, let stage = snapshot.stageText, !stage.isEmpty {
                        Text(stage)
                            .font(.caption2)
                            .foregroundStyle(.secondary)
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
                .strokeBorder(MenuBarPalette.cardBorder, lineWidth: 0.7)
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
                .fill(snapshot.running ? OrbitTokens.Palette.successSolid : MenuBarPalette.idleDot)
                .frame(width: 7, height: 7)
        }
        .frame(width: 12, height: 12)
    }

    private var primaryActionLabel: String {
        if snapshot.installing {
            return snapshot.hasLocalRunner ? l10n.t(OrbitL10n.Common.menuBarStarting) : l10n.t(OrbitL10n.Common.menuBarConnecting)
        }
        return snapshot.hasLocalRunner ? l10n.t(OrbitL10n.Common.menuBarStart) : l10n.t(OrbitL10n.Common.menuBarConnectThisMac)
    }

    private var statusWord: String {
        if snapshot.installing { return snapshot.hasLocalRunner ? l10n.t(OrbitL10n.Common.menuBarStarting) : l10n.t(OrbitL10n.Common.menuBarConnecting) }
        if snapshot.running { return l10n.t(OrbitL10n.Common.menuBarConnected) }
        if !snapshot.hasLocalRunner { return l10n.t(OrbitL10n.Common.off) }
        return snapshot.serviceInstalled ? l10n.t(OrbitL10n.Common.menuBarStopped) : l10n.t(OrbitL10n.Common.menuBarNotInstalled)
    }

    private var statusStyle: AnyShapeStyle {
        if snapshot.installing { return AnyShapeStyle(MenuBarPalette.brandFg) }
        return snapshot.running ? AnyShapeStyle(MenuBarPalette.successFg) : AnyShapeStyle(.secondary)
    }
}

// MARK: - Translucent Glass Palette

/// Preconverted translucent tokens for macOS frosted/Liquid Glass `MenuBarExtra` popovers. Every
/// surface, hairline, and status tint uses alpha blending rather than opaque light hex fills so
/// cards harmonize with macOS vibrancy over any desktop wallpaper.
private enum MenuBarPalette {
    static let cardBg = Color(
        light: Color.black.opacity(0.055),
        dark: Color.white.opacity(0.075)
    )
    static let cardHoverBg = Color(
        light: Color.black.opacity(0.095),
        dark: Color.white.opacity(0.115)
    )
    static let cardBorder = Color(
        light: Color.black.opacity(0.10),
        dark: Color.white.opacity(0.13)
    )
    static let separator = Color(
        light: Color.black.opacity(0.11),
        dark: Color.white.opacity(0.12)
    )
    static let rowHoverBg = Color(
        light: Color.black.opacity(0.07),
        dark: Color.white.opacity(0.10)
    )
    static let disabledFg = Color(
        light: Color.black.opacity(0.30),
        dark: Color.white.opacity(0.30)
    )
    static let idleDot = Color(
        light: Color.black.opacity(0.30),
        dark: Color.white.opacity(0.34)
    )
    static let buttonBg = Color(
        light: Color.white.opacity(0.46),
        dark: Color.white.opacity(0.11)
    )
    static let buttonHoverBg = Color(
        light: Color.white.opacity(0.68),
        dark: Color.white.opacity(0.17)
    )
    static let buttonBorder = Color(
        light: Color.black.opacity(0.11),
        dark: Color.white.opacity(0.14)
    )
    static let warningFg = Color(
        light: Color(red: 158 / 255, green: 76 / 255, blue: 4 / 255),
        dark: Color(red: 255 / 255, green: 194 / 255, blue: 108 / 255)
    )
    static let warningTint = Color(
        light: Color(red: 232 / 255, green: 122 / 255, blue: 10 / 255, opacity: 0.14),
        dark: Color(red: 240 / 255, green: 150 / 255, blue: 42 / 255, opacity: 0.20)
    )
    static let warningTintHover = Color(
        light: Color(red: 232 / 255, green: 122 / 255, blue: 10 / 255, opacity: 0.21),
        dark: Color(red: 240 / 255, green: 150 / 255, blue: 42 / 255, opacity: 0.28)
    )
    static let warningBorder = Color(
        light: Color(red: 186 / 255, green: 96 / 255, blue: 8 / 255, opacity: 0.26),
        dark: Color(red: 245 / 255, green: 166 / 255, blue: 66 / 255, opacity: 0.32)
    )
    static let successFg = Color(
        light: Color(red: 18 / 255, green: 106 / 255, blue: 42 / 255),
        dark: Color(red: 112 / 255, green: 226 / 255, blue: 140 / 255)
    )
    static let successTint = Color(
        light: Color(red: 28 / 255, green: 140 / 255, blue: 56 / 255, opacity: 0.12),
        dark: Color(red: 58 / 255, green: 188 / 255, blue: 92 / 255, opacity: 0.17)
    )
    static let successTintHover = Color(
        light: Color(red: 28 / 255, green: 140 / 255, blue: 56 / 255, opacity: 0.18),
        dark: Color(red: 58 / 255, green: 188 / 255, blue: 92 / 255, opacity: 0.24)
    )
    static let successBorder = Color(
        light: Color(red: 24 / 255, green: 122 / 255, blue: 48 / 255, opacity: 0.22),
        dark: Color(red: 78 / 255, green: 206 / 255, blue: 110 / 255, opacity: 0.28)
    )
    static let brandFg = Color(
        light: Color(red: 28 / 255, green: 84 / 255, blue: 230 / 255),
        dark: Color(red: 142 / 255, green: 180 / 255, blue: 255 / 255)
    )
    static let brandTint = Color(
        light: Color(red: 40 / 255, green: 102 / 255, blue: 255 / 255, opacity: 0.11),
        dark: Color(red: 96 / 255, green: 146 / 255, blue: 255 / 255, opacity: 0.18)
    )
    static let brandTintHover = Color(
        light: Color(red: 40 / 255, green: 102 / 255, blue: 255 / 255, opacity: 0.17),
        dark: Color(red: 96 / 255, green: 146 / 255, blue: 255 / 255, opacity: 0.26)
    )
    static let brandBorder = Color(
        light: Color(red: 40 / 255, green: 102 / 255, blue: 255 / 255, opacity: 0.23),
        dark: Color(red: 118 / 255, green: 162 / 255, blue: 255 / 255, opacity: 0.30)
    )
}
