#if os(macOS)
import AppKit
import SwiftUI
import OrbitKit

/// Right-hand detail panel for a hosted app in Settings → Apps (`docs/cloud-services-design.md` §6),
/// mirroring web's `AppPanel.tsx`, `AppConfiguration.tsx`, and `AppDialogs.tsx`.
struct MacAppPanel: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.openURL) private var openURL

    let service: HostedService
    let onClose: () -> Void

    @State private var now = Date()
    @State private var actionPending: String?
    @State private var visibilityBusy = false
    @State private var askingPublicNoEnd = false
    @State private var askingUndoRestore = false
    @State private var askingRollback = false
    @State private var showingRestoreSheet = false
    @State private var showingGrowSheet = false
    @State private var showingDeleteSheet = false

    @State private var chosenLogComponent = "all"
    @State private var logsText: String?
    @State private var logsLoading = true
    @State private var logsError: String?

    private static let weekSeconds: TimeInterval = 7 * 24 * 60 * 60

    var body: some View {
        let canManage = model.accounts.manages
        let canWork = model.accounts.mayWork
        let busy = actionPending != nil || service.state == "STOPPING" || model.services?.busyServiceID == service.id
        let settled = AccountServices.settledStates.contains(service.state) && !busy && canWork
        let canRestoreBackup = service.canRestore && canWork && !busy
        let problem = AccountServices.appProblem(service, l10n: l10n)

        VStack(alignment: .leading, spacing: 0) {
            panelHeader

            ScrollView {
                VStack(alignment: .leading, spacing: 20) {
                    progressNotice
                    if let problem {
                        panelAlert(tone: problem.tone == .danger ? .error : .warning, title: problem.text, description: nil)
                    }
                    deployFailureNotice
                    lastRestoreFailedNotice

                    addressSection(canManage: canManage)
                    componentsSection
                    backupsSection(canRestore: canRestoreBackup)
                    diskSection(canGrow: settled)
                    versionsSection(canReturn: settled)
                    logsSection
                    MacAppConfigurationSection(service: service,
                                               canManage: canManage,
                                               canWork: canWork,
                                               restarting: actionPending == "restart",
                                               onRestart: { Task { await runAction("restart") } })
                    controlsSection(busy: busy, canWork: canWork)
                }
                .padding(16)
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        .orbitConfirmation(l10n.t(OrbitL10n.Settings.servicesPublicUntilOffConfirmTitle), isPresented: $askingPublicNoEnd) {
            Button(l10n.t(OrbitL10n.Settings.servicesMakePublic)) {
                Task { await setVisibility("public", untilTurnedOff: true) }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(l10n.t(OrbitL10n.Settings.servicesPublicUntilOffConfirmDesc))
        }
        .orbitConfirmation(l10n.t(OrbitL10n.Settings.servicesUndoRestoreTitle), isPresented: $askingUndoRestore) {
            Button(l10n.t(OrbitL10n.Settings.servicesUndoRestoreConfirm), role: .destructive) {
                Task { await undoLastRestore() }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            let undoDesc = AccountServices.restoreUndoDescription(offer: AccountServices.restoreUndoOffer(for: service), action: "undo", l10n: l10n)
            Text(l10n.t(OrbitL10n.Settings.servicesUndoRestoreDesc, ["undo": .text(undoDesc)]))
        }
        .orbitConfirmation(l10n.t(OrbitL10n.Settings.servicesRollbackTitle, ["version": .number(service.previousRelease?.sequence ?? 0)]),
                           isPresented: $askingRollback) {
            Button(l10n.t(OrbitL10n.Settings.servicesRollbackConfirm)) {
                Task { await runRollback() }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(l10n.t(OrbitL10n.Settings.servicesRollbackDesc))
        }
        .sheet(isPresented: $showingRestoreSheet) {
            MacServiceRestoreSheet(service: service)
        }
        .sheet(isPresented: $showingGrowSheet) {
            MacServiceGrowDiskSheet(service: service)
        }
        .sheet(isPresented: $showingDeleteSheet) {
            MacServiceDeleteSheet(service: service, onDeleted: onClose)
        }
        .task(id: "\(service.id)|\(chosenLogComponent)|\(service.state)") {
            await loadLogs(initial: true)
            guard AccountServices.liveLogStates.contains(service.state) else { return }
            await ViewPoll.run(model, every: 3, inFlight: { 3 }) {
                now = Date()
                await loadLogs(initial: false)
            }
        }
    }

    // MARK: - Header

    private var panelHeader: some View {
        HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 8) {
                    Text(service.name)
                        .font(.orbitHeader)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .lineLimit(1)
                    MacServiceStateBadge(service: service)
                }
                if let purpose = service.purpose, !purpose.isEmpty {
                    Text(purpose)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Button(action: onClose) {
                Image(systemName: "xmark")
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .frame(width: 26, height: 26)
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
            .help(l10n.t(OrbitL10n.Common.close))
        }
        .padding(.horizontal, 16)
        .padding(.vertical, 12)
        .overlay(alignment: .bottom) {
            Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
        }
    }

    // MARK: - Notices

    private enum AlertTone { case info, warning, error }

    private func panelAlert(tone: AlertTone, title: String, description: String?, action: AnyView? = nil) -> some View {
        let fill: Color = {
            switch tone {
            case .info: return OrbitTokens.Palette.brandTint
            case .warning: return OrbitTokens.Palette.warningBg
            case .error: return OrbitTokens.Palette.errorSolid.opacity(0.10)
            }
        }()
        let border: Color = {
            switch tone {
            case .info: return OrbitTokens.Palette.brandBorder
            case .warning: return OrbitTokens.Palette.warningBorder
            case .error: return OrbitTokens.Palette.errorSolid.opacity(0.32)
            }
        }()
        return HStack(alignment: .top, spacing: 10) {
            VStack(alignment: .leading, spacing: 3) {
                Text(title)
                    .font(.orbitSubtext.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .fixedSize(horizontal: false, vertical: true)
                if let description, !description.isEmpty {
                    Text(description)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            if let action { action }
        }
        .padding(12)
        .background(fill, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
            .strokeBorder(border, lineWidth: 1))
    }

    @ViewBuilder
    private var progressNotice: some View {
        if service.state == "AWAITING_SECRETS" {
            let missing = service.components.flatMap { comp in
                comp.secrets.filter { $0.required && !$0.set }.map { "\($0.name) (\(comp.name))" }
            }
            let desc = missing.isEmpty
                ? l10n.t(OrbitL10n.Settings.servicesProgressWaitingSecretsGeneric)
                : l10n.t(OrbitL10n.Settings.servicesProgressWaitingSecretsNamed, ["secrets": .text(AccountServices.listText(missing, l10n: l10n))])
            panelAlert(tone: .warning, title: l10n.t(OrbitL10n.Settings.servicesProgressWaitingSecretsTitle), description: desc)
        } else if service.state == "QUEUED" {
            panelAlert(tone: .info,
                       title: l10n.t(OrbitL10n.Settings.servicesProgressQueuedTitle),
                       description: l10n.t(OrbitL10n.Settings.servicesProgressQueuedDesc))
        } else if AccountServices.isRestoring(service) {
            let title = service.backup.restore?.targetAt.map {
                l10n.t(OrbitL10n.Settings.servicesProgressRestoringAtTitle, ["time": .text(AccountServices.when($0, l10n: l10n))])
            } ?? l10n.t(OrbitL10n.Settings.servicesProgressRestoringCopyTitle)
            panelAlert(tone: .info, title: title, description: l10n.t(OrbitL10n.Settings.servicesProgressRestoringDesc))
        } else if (service.state == "PROVISIONING" || service.state == "DEPLOYING") && service.health != "UNHEALTHY" {
            if let next = service.nextRelease {
                if let current = service.currentRelease {
                    panelAlert(tone: .info,
                               title: l10n.t(OrbitL10n.Settings.servicesProgressDeployingTitle, ["version": .number(next.sequence)]),
                               description: l10n.t(OrbitL10n.Settings.servicesProgressDeployingDesc, [
                                   "next": .number(next.sequence),
                                   "current": .number(current.sequence),
                               ]))
                } else {
                    panelAlert(tone: .info,
                               title: l10n.t(OrbitL10n.Settings.servicesProgressFirstStartTitle),
                               description: l10n.t(OrbitL10n.Settings.servicesProgressFirstStartDesc))
                }
            } else {
                panelAlert(tone: .info,
                           title: l10n.t(OrbitL10n.Settings.servicesStateStarting),
                           description: l10n.t(OrbitL10n.Settings.servicesProgressStartingDesc))
            }
        }
    }

    @ViewBuilder
    private var deployFailureNotice: some View {
        if let failed = service.lastDeployFailure, service.nextRelease == nil {
            let title = service.currentRelease.map {
                l10n.t(OrbitL10n.Settings.servicesDeployFailedToVersionTitle, [
                    "failed": .number(failed.sequence),
                    "current": .number($0.sequence),
                ])
            } ?? l10n.t(OrbitL10n.Settings.servicesDeployFailedToPrevTitle, ["failed": .number(failed.sequence)])
            let trimmed = failed.failure?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let desc = trimmed.isEmpty
                ? l10n.t(OrbitL10n.Settings.servicesDeployFailedDescNoReason)
                : l10n.t(OrbitL10n.Settings.servicesDeployFailedDesc, ["failure": .text(trimmed)])
            panelAlert(tone: .warning, title: title, description: desc)
        }
    }

    @ViewBuilder
    private var lastRestoreFailedNotice: some View {
        if let restore = service.backup.restore,
           restore.state == "FAILED",
           let ended = restore.endedAt.flatMap(RelativeTime.parse),
           now.timeIntervalSince(ended) < Self.weekSeconds {
            let trimmed = restore.failure?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
            let desc = trimmed.isEmpty
                ? l10n.t(OrbitL10n.Settings.servicesLastRestoreFailedDescNoReason)
                : l10n.t(OrbitL10n.Settings.servicesLastRestoreFailedDesc, ["failure": .text(trimmed)])
            panelAlert(tone: .warning, title: l10n.t(OrbitL10n.Settings.servicesLastRestoreFailedTitle), description: desc)
        }
    }

    // MARK: - Sections

    private func sectionHead(_ title: String, @ViewBuilder trailing: () -> some View = { EmptyView() }) -> some View {
        HStack(alignment: .center, spacing: 8) {
            Text(title)
                .font(.orbitSubtext.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.text1)
            Spacer(minLength: 4)
            trailing()
        }
    }

    private func addressSection(canManage: Bool) -> some View {
        let isPublic = service.visibility == "public"
        let noBackups = service.backup.state == "OFF"
        return VStack(alignment: .leading, spacing: 10) {
            sectionHead(l10n.t(OrbitL10n.Settings.servicesSectionAddress))
            if let url = service.url {
                HStack(spacing: 8) {
                    Button {
                        Task { await openAppURL() }
                    } label: {
                        HStack(spacing: 4) {
                            Text(url)
                                .font(.orbitNote)
                                .lineLimit(1)
                            Image(systemName: "arrow.up.right")
                                .font(.orbitBadge)
                        }
                        .foregroundStyle(OrbitTokens.Palette.brand)
                    }
                    .buttonStyle(.plain)

                    Spacer(minLength: 4)

                    Button(l10n.t(OrbitL10n.Settings.servicesCopy)) {
                        NSPasteboard.general.clearContents()
                        if NSPasteboard.general.setString(url, forType: .string) {
                            model.showToast(l10n.t(OrbitL10n.Settings.servicesAddressCopied))
                        } else {
                            model.showToast(l10n.t(OrbitL10n.Settings.servicesAddressCopyFailed), tone: .error)
                        }
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                }

                HStack(spacing: 8) {
                    Text(isPublic ? AccountServices.publicLabel(service, l10n: l10n) : l10n.t(OrbitL10n.Settings.servicesOnlyYouSignedIn))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                    Spacer(minLength: 4)
                    SettingsMacSwitch(label: l10n.t(OrbitL10n.Settings.servicesVisPublic), isOn: Binding(
                        get: { isPublic },
                        set: { on in
                            guard !visibilityBusy else { return }
                            Task { await setVisibility(on ? "public" : "owner") }
                        }
                    ))
                    .disabled(!canManage || service.publicBlocked || visibilityBusy)
                }

                if service.publicBlocked {
                    Text(l10n.t(OrbitL10n.Settings.servicesPublicRevokedNote))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .fixedSize(horizontal: false, vertical: true)
                } else if !service.publicUntilTurnedOff {
                    HStack(alignment: .center, spacing: 8) {
                        Text(l10n.t(noBackups ? OrbitL10n.Settings.servicesPublicNeedsBackupsNote : OrbitL10n.Settings.servicesPublic24hNote))
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .fixedSize(horizontal: false, vertical: true)
                        Spacer(minLength: 4)
                        Button(l10n.t(OrbitL10n.Settings.servicesPublicUntilITurnItOff)) {
                            askingPublicNoEnd = true
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                        .disabled(!canManage || noBackups || visibilityBusy)
                    }
                }
            } else {
                Text(l10n.t(OrbitL10n.Settings.servicesNoAddressNote))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }
        }
    }

    private var componentsSection: some View {
        let parts = service.components.sorted { a, b in
            let ua = a.hasUrl ? 1 : 0
            let ub = b.hasUrl ? 1 : 0
            if ua != ub { return ua > ub }
            let pa = a.preset != nil ? 1 : 0
            let pb = b.preset != nil ? 1 : 0
            return pa < pb
        }
        let usesDatabase = parts.contains { $0.setByOrbit.contains("DATABASE_URL") }
        let cores = AccountServices.coresText(service.cpuMillis, l10n: l10n)
        let memory = String(Int((Double(service.memoryMiB) / 1024.0).rounded()))
        let disk = String(service.diskGiB)

        return VStack(alignment: .leading, spacing: 10) {
            sectionHead(l10n.t(OrbitL10n.Settings.servicesSectionComponents))
            VStack(alignment: .leading, spacing: 6) {
                ForEach(Array(parts.enumerated()), id: \.element.id) { idx, part in
                    if idx > 0 && part.preset != nil && usesDatabase {
                        HStack(spacing: 4) {
                            Image(systemName: "lock")
                                .font(.orbitBadge)
                            Text(l10n.t(OrbitL10n.Settings.servicesCompPrivateLink))
                                .font(.orbitBadge)
                        }
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(.leading, 8)
                    }
                    componentCard(part)
                }
            }
            Text(l10n.t(parts.count > 1 ? OrbitL10n.Settings.servicesCompShareResources : OrbitL10n.Settings.servicesCompOwnResources, [
                "cores": .text(cores),
                "memory": .text(memory),
                "disk": .text(disk),
            ]))
            .font(.orbitNote)
            .foregroundStyle(OrbitTokens.Palette.text3)
            .fixedSize(horizontal: false, vertical: true)
        }
    }

    private func componentCard(_ part: ServiceComponent) -> some View {
        let sizes = service.folders.compactMap { folder -> Int? in
            guard folder.mounted, folder.component == part.name else { return nil }
            return folder.usedBytes
        }
        let accessLabel = part.hasUrl
            ? l10n.t(service.visibility == "public" ? OrbitL10n.Settings.servicesCompPublicAddress : OrbitL10n.Settings.servicesCompOwnerAddress)
            : l10n.t(OrbitL10n.Settings.servicesCompPrivate)
        let portLabel = l10n.t(OrbitL10n.Settings.servicesCompPort, ["port": .number(part.port)])
        let dataLabel = sizes.isEmpty ? nil : l10n.t(OrbitL10n.Settings.servicesCompDataSize, [
            "size": .text(DriveLogic.storageSize(sizes.reduce(0, +))),
        ])
        let facts = [accessLabel, portLabel, dataLabel].compactMap { $0 }.joined(separator: " · ")

        return HStack(alignment: .top, spacing: 10) {
            Image(systemName: part.preset == "postgres" ? "cylinder" : "globe")
                .font(.orbitListTitle)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .padding(.top, 2)
            VStack(alignment: .leading, spacing: 3) {
                HStack(spacing: 6) {
                    Text(part.name)
                        .font(.orbitSubtext.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text(AccountServices.partKind(part, l10n: l10n))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .lineLimit(1)
                    if let health = part.health {
                        MacServiceStateBadge(
                            label: l10n.t(health == "HEALTHY" ? OrbitL10n.Settings.servicesStateHealthy : OrbitL10n.Settings.servicesStateUnhealthy),
                            tone: health == "HEALTHY" ? .healthy : .warning
                        )
                    } else if service.state == "RUNNING" {
                        MacServiceStateBadge(label: l10n.t(OrbitL10n.Settings.servicesStateStarting), tone: .deploying)
                    }
                }
                Text(facts)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                if part.health == "UNHEALTHY", let detail = part.healthDetail, !detail.isEmpty {
                    Text(detail)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.warning)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        .padding(10)
        .background(OrbitTokens.Palette.bgSubtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
    }

    private func backupsSection(canRestore: Bool) -> some View {
        let backup = service.backup
        let files = AccountServices.filePaths(service)
        let on = backup.state != "OFF" && backup.state != "NOTHING_TO_BACK_UP"
        let undoUntilDate: Date? = {
            guard let r = backup.restore, r.state == "DONE", r.undoBackupId != nil,
                  let ended = r.endedAt.flatMap(RelativeTime.parse) else { return nil }
            let until = ended.addingTimeInterval(Self.weekSeconds)
            return until > now ? until : nil
        }()

        return VStack(alignment: .leading, spacing: 10) {
            sectionHead(l10n.t(OrbitL10n.Settings.servicesSectionBackups)) {
                if on {
                    Button(l10n.t(OrbitL10n.Settings.servicesRestoreEllipsis)) {
                        showingRestoreSheet = true
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .disabled(!canRestore || backup.lastGoodAt == nil)
                }
            }
            MacAppFactBox {
                if backup.state == "OFF" {
                    MacAppFactRow(title: l10n.t(OrbitL10n.Settings.servicesNoBackupsTitle),
                                  detail: l10n.t(OrbitL10n.Settings.servicesNoBackupsDetail),
                                  first: true)
                } else if backup.state == "NOTHING_TO_BACK_UP" {
                    MacAppFactRow(title: l10n.t(OrbitL10n.Settings.servicesBackupNothing),
                                  detail: l10n.t(OrbitL10n.Settings.servicesNoSavedDataDetail),
                                  first: true)
                } else {
                    if let db = backup.database {
                        let fail = db.lastFailure.map { " " + l10n.t(OrbitL10n.Settings.servicesLastTryFailed, ["reason": .text($0.reason)]) } ?? ""
                        MacAppFactRow(title: l10n.t(OrbitL10n.Settings.servicesDatabaseTitle),
                                      detail: l10n.t(OrbitL10n.Settings.servicesDatabaseBackupDetail) + fail,
                                      first: true) {
                            ageText(at: db.completeUntil, late: db.state == "LATE")
                        }
                    }
                    let filesTitle = files.isEmpty
                        ? l10n.t(OrbitL10n.Settings.servicesFullCopyTitle)
                        : l10n.t(OrbitL10n.Settings.servicesFilesInTitle, ["paths": .text(AccountServices.listText(files, l10n: l10n))])
                    let filesBase = l10n.t(service.state == "STOPPED" ? OrbitL10n.Settings.servicesFilesStoppedDetail : OrbitL10n.Settings.servicesFilesRunningDetail)
                    let filesFail = backup.lastFailure.map { " " + l10n.t(OrbitL10n.Settings.servicesLastTryFailed, ["reason": .text($0.reason)]) } ?? ""
                    MacAppFactRow(title: filesTitle, detail: filesBase + filesFail, first: backup.database == nil) {
                        ageText(at: backup.lastGoodAt, late: backup.state == "LATE")
                    }

                    let test = backup.restoreTest
                    let testDetail = (test?.state == "FAILED" ? test?.failure : nil) ?? l10n.t(OrbitL10n.Settings.servicesRestoreTestDetail)
                    MacAppFactRow(title: l10n.t(OrbitL10n.Settings.servicesRestoreTestTitle), detail: testDetail, first: false) {
                        if let test {
                            if test.state == "RUNNING" {
                                Text(l10n.t(OrbitL10n.Settings.servicesRestoreTestRunning))
                                    .font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2)
                            } else {
                                let time = AccountServices.when(test.endedAt ?? test.startedAt, l10n: l10n)
                                Text(l10n.t(test.state == "DONE" ? OrbitL10n.Settings.servicesRestoreTestPassed : OrbitL10n.Settings.servicesRestoreTestFailed, ["time": .text(time)]))
                                    .font(.orbitNote)
                                    .foregroundStyle(test.state == "DONE" ? OrbitTokens.Palette.successSolid : OrbitTokens.Palette.warning)
                            }
                        } else {
                            Text(l10n.t(OrbitL10n.Settings.servicesNotYet))
                                .font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
                        }
                    }

                    if let until = undoUntilDate, let ended = backup.restore?.endedAt {
                        let untilISO = ISO8601DateFormatter().string(from: until)
                        MacAppFactRow(title: l10n.t(OrbitL10n.Settings.servicesRestoredAtTitle, ["time": .text(AccountServices.when(ended, l10n: l10n))]),
                                      detail: l10n.t(OrbitL10n.Settings.servicesRestoredUndoUntil, ["time": .text(AccountServices.when(untilISO, l10n: l10n))]),
                                      first: false) {
                            Button(l10n.t(OrbitL10n.Settings.servicesUndoEllipsis)) {
                                askingUndoRestore = true
                            }
                            .buttonStyle(MacWebButtonStyle(small: true))
                            .disabled(!canRestore)
                        }
                    }
                }
            }
        }
    }

    private func ageText(at: String?, late: Bool) -> some View {
        Text(at.map { AccountServices.since($0, now: now, l10n: l10n) } ?? l10n.t(OrbitL10n.Settings.servicesNotYet))
            .font(.orbitNote)
            .foregroundStyle((at == nil || late) ? OrbitTokens.Palette.warning : OrbitTokens.Palette.successSolid)
    }

    private func diskSection(canGrow: Bool) -> some View {
        let notKept = service.components.flatMap { comp in comp.notKept.map { (comp.name, $0.path, $0.reason) } }
        return VStack(alignment: .leading, spacing: 10) {
            sectionHead(l10n.t(OrbitL10n.Settings.servicesSectionDisk)) {
                Button(l10n.t(OrbitL10n.Settings.servicesGrowEllipsis)) {
                    showingGrowSheet = true
                }
                .buttonStyle(MacWebButtonStyle(small: true))
                .disabled(!canGrow)
            }
            MacAppFactBox {
                VStack(alignment: .leading, spacing: 6) {
                    Text(l10n.t(OrbitL10n.Settings.servicesGiB, ["gib": .number(service.diskGiB)]))
                        .font(.orbitSubtext.weight(.medium))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    if let disk = service.disk {
                        let usedPct = disk.totalBytes > 0 ? min(100, max(0, Int((Double(disk.usedBytes) / Double(disk.totalBytes) * 100.0).rounded()))) : 0
                        Text(l10n.t(OrbitL10n.Settings.servicesDiskUsageLine, [
                            "used": .text(DriveLogic.storageSize(disk.usedBytes)),
                            "free": .text(DriveLogic.storageSize(disk.freeBytes)),
                            "ago": .text(AccountServices.since(disk.measuredAt, now: now, l10n: l10n)),
                        ]))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)

                        GeometryReader { proxy in
                            ZStack(alignment: .leading) {
                                Capsule().fill(OrbitTokens.Palette.fillMuted)
                                if usedPct > 0 {
                                    Capsule()
                                        .fill(disk.low ? OrbitTokens.Palette.warningSolid : OrbitTokens.Palette.brand)
                                        .frame(width: max(2, proxy.size.width * CGFloat(usedPct) / 100.0))
                                }
                            }
                        }
                        .frame(height: 6)
                        .accessibilityLabel(l10n.t(OrbitL10n.Settings.servicesDiskPercentUsed, ["percent": .number(usedPct)]))

                        if disk.low {
                            Text(disk.largestFolder.map {
                                l10n.t(OrbitL10n.Settings.servicesDiskNearlyFullLargest, ["folder": .text($0)])
                            } ?? l10n.t(OrbitL10n.Settings.servicesDiskNearlyFull))
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.warning)
                        }
                    } else {
                        Text(l10n.t(OrbitL10n.Settings.servicesDiskReadWhileRunning))
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                    }
                }
                .padding(10)

                ForEach(service.folders) { folder in
                    let detail = [
                        folder.component,
                        folder.name,
                        folder.fromImage ? l10n.t(OrbitL10n.Settings.servicesFolderDeclaredByImage) : nil,
                        !folder.mounted ? l10n.t(OrbitL10n.Settings.servicesFolderUnmountedNote) : nil,
                    ].compactMap { $0 }.joined(separator: " · ")

                    HStack(alignment: .top, spacing: 8) {
                        VStack(alignment: .leading, spacing: 2) {
                            HStack(spacing: 6) {
                                Text(folder.path)
                                    .font(.orbitMonoCompact)
                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                if !folder.mounted {
                                    MacServiceStateBadge(label: l10n.t(OrbitL10n.Settings.servicesFolderNotMounted), tone: .stopped)
                                }
                            }
                            Text(detail)
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                        .frame(maxWidth: .infinity, alignment: .leading)
                        if let bytes = folder.usedBytes {
                            Text(DriveLogic.storageSize(bytes))
                                .font(.orbitNote)
                                .monospacedDigit()
                                .foregroundStyle(OrbitTokens.Palette.text2)
                        }
                    }
                    .padding(10)
                    .overlay(alignment: .top) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
                }

                ForEach(Array(notKept.enumerated()), id: \.offset) { _, item in
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(item.1)
                                .font(.orbitMonoCompact)
                                .foregroundStyle(OrbitTokens.Palette.text1)
                            MacServiceStateBadge(label: l10n.t(OrbitL10n.Settings.servicesFolderNotKept), tone: .warning)
                        }
                        Text(l10n.t(OrbitL10n.Settings.servicesFolderNotKeptDetail, ["component": .text(item.0), "reason": .text(item.2)]))
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .padding(10)
                    .overlay(alignment: .top) { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
                }
            }
            Text(l10n.t(service.folders.contains(where: \.mounted) ? OrbitL10n.Settings.servicesDiskKeptNote : OrbitL10n.Settings.servicesDiskNothingKeptNote))
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .fixedSize(horizontal: false, vertical: true)
        }
    }

    @ViewBuilder
    private func versionsSection(canReturn: Bool) -> some View {
        let hasAny = service.nextRelease != nil || service.lastDeployFailure != nil || service.currentRelease != nil || service.previousRelease != nil
        if hasAny {
            VStack(alignment: .leading, spacing: 10) {
                sectionHead(l10n.t(OrbitL10n.Settings.servicesSectionVersions))
                MacAppFactBox {
                    var isFirst = true
                    let takeFirst = { () -> Bool in defer { isFirst = false }; return isFirst }

                    if let next = service.nextRelease {
                        versionRow(sequence: next.sequence,
                                   badge: (l10n.t(OrbitL10n.Settings.servicesStateDeploying), .deploying),
                                   detail: nil,
                                   first: takeFirst()) { EmptyView() }
                    }
                    if let failed = service.lastDeployFailure {
                        versionRow(sequence: failed.sequence,
                                   badge: (l10n.t(OrbitL10n.Settings.servicesStateFailed), .danger),
                                   detail: versionAbout(at: failed.at, changed: failed.changed),
                                   first: takeFirst()) { EmptyView() }
                    }
                    if let current = service.currentRelease {
                        let live = service.state == "RUNNING"
                        versionRow(sequence: current.sequence,
                                   badge: (l10n.t(live ? OrbitL10n.Settings.servicesVersionLive : OrbitL10n.Settings.servicesVersionCurrent), live ? .healthy : .stopped),
                                   detail: versionAbout(at: current.liveAt, changed: current.changed),
                                   first: takeFirst()) { EmptyView() }
                    }
                    if let previous = service.previousRelease {
                        versionRow(sequence: previous.sequence,
                                   badge: nil,
                                   detail: versionAbout(at: previous.liveAt, changed: previous.changed),
                                   first: takeFirst()) {
                            Button(l10n.t(OrbitL10n.Settings.servicesGoBackToThis)) {
                                askingRollback = true
                            }
                            .buttonStyle(MacWebButtonStyle(small: true))
                            .disabled(!canReturn)
                        }
                    }
                }
            }
        }
    }

    private func versionAbout(at: String?, changed: [String]) -> String? {
        let time = at.map { AccountServices.when($0, l10n: l10n) }
        let compPart: String? = {
            guard service.components.count > 1, !changed.isEmpty else { return nil }
            if changed.count == 1 {
                return l10n.t(OrbitL10n.Settings.servicesVersionOnlyComponent, ["component": .text(changed[0])])
            }
            return AccountServices.listText(changed, l10n: l10n)
        }()
        let parts = [time, compPart].compactMap { $0 }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    private func versionRow<Trailing: View>(sequence: Int, badge: (String, AccountServices.Tone)?, detail: String?, first: Bool, @ViewBuilder trailing: () -> Trailing) -> some View {
        HStack(alignment: .center, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(l10n.t(OrbitL10n.Settings.servicesVersionTitle, ["version": .number(sequence)]))
                        .font(.orbitSubtext.weight(.medium))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    if let badge {
                        MacServiceStateBadge(label: badge.0, tone: badge.1)
                    }
                }
                if let detail {
                    Text(detail)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            trailing()
        }
        .padding(10)
        .overlay(alignment: .top) {
            if !first { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
        }
    }

    private var logsSection: some View {
        let names = service.components.map(\.name)
        let activeTab = (names.count == 1 || names.contains(chosenLogComponent)) ? chosenLogComponent : "all"
        let live = AccountServices.liveLogStates.contains(service.state)
        let display: String = {
            if logsLoading && logsText == nil { return l10n.t(OrbitL10n.Settings.servicesLogsLoading) }
            if let err = logsError, logsText == nil { return l10n.t(OrbitL10n.Settings.servicesLogsError, ["reason": .text(err)]) }
            if let text = logsText, !text.isEmpty { return text }
            return l10n.t(live ? OrbitL10n.Settings.servicesLogsEmptyLive : OrbitL10n.Settings.servicesLogsEmptyStopped)
        }()

        return VStack(alignment: .leading, spacing: 10) {
            sectionHead(l10n.t(OrbitL10n.Settings.servicesSectionLogs)) {
                if names.count > 1 {
                    HStack(spacing: 4) {
                        ForEach(["all"] + names, id: \.self) { tab in
                            let picked = activeTab == tab
                            Button(tab == "all" ? l10n.t(OrbitL10n.Settings.servicesLogsAll) : tab) {
                                chosenLogComponent = tab
                            }
                            .buttonStyle(.plain)
                            .font(.orbitBadge.weight(picked ? .semibold : .regular))
                            .foregroundStyle(picked ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text2)
                            .padding(.horizontal, 7)
                            .padding(.vertical, 3)
                            .background(picked ? OrbitTokens.Palette.brandTint : OrbitTokens.Palette.fillMuted,
                                        in: RoundedRectangle(cornerRadius: 5, style: .continuous))
                        }
                    }
                }
            }

            ScrollView([.horizontal, .vertical]) {
                Text(display)
                    .font(.orbitMonoFine)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .textSelection(.enabled)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(10)
            }
            .frame(minHeight: 120, maxHeight: 240)
            .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
            .accessibilityLabel(l10n.t(OrbitL10n.Settings.servicesLogsTailAria))
        }
    }

    private func controlsSection(busy: Bool, canWork: Bool) -> some View {
        let canStart = ["STOPPED", "FAILED", "CRASH_LOOP", "AWAITING_SECRETS"].contains(service.state)
        let canStop = ["RUNNING", "DEPLOYING", "PROVISIONING", "QUEUED", "CRASH_LOOP"].contains(service.state)
        let canRestart = ["RUNNING", "DEPLOYING", "CRASH_LOOP"].contains(service.state)

        return VStack(alignment: .leading, spacing: 10) {
            sectionHead(l10n.t(OrbitL10n.Settings.servicesSectionControls))
            HStack(spacing: 8) {
                if canStart {
                    Button(l10n.t(OrbitL10n.Settings.servicesStartApp)) {
                        Task { await runAction("start") }
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .disabled(busy || !canWork)
                }
                if canStop {
                    Button(l10n.t(OrbitL10n.Settings.servicesStopApp)) {
                        Task { await runAction("stop") }
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .disabled(busy || !canWork)
                }
                if canRestart {
                    Button(l10n.t(OrbitL10n.Settings.servicesRestartApp)) {
                        Task { await runAction("restart") }
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .disabled(busy || !canWork)
                }
                Button(l10n.t(OrbitL10n.Settings.servicesDeleteEllipsis)) {
                    showingDeleteSheet = true
                }
                .buttonStyle(MacWebButtonStyle(kind: .danger, small: true))
                .disabled(busy || !canWork)
            }
        }
    }

    // MARK: - Actions

    private func runAction(_ kind: String) async {
        guard let store = model.services else { return }
        actionPending = kind
        defer { actionPending = nil }
        do {
            try await store.perform(kind, id: service.id)
            let key = kind == "start" ? OrbitL10n.Settings.servicesToastStarting
                : kind == "stop" ? OrbitL10n.Settings.servicesToastStopping
                : OrbitL10n.Settings.servicesToastRestarting
            model.showToast(l10n.t(key))
        } catch {
            model.showToast(l10n.t(OrbitL10n.Settings.servicesToastActionFailed), detail: APIClient.failureReason(error), tone: .error)
        }
    }

    private func setVisibility(_ next: String, untilTurnedOff: Bool = false) async {
        guard let store = model.services else { return }
        visibilityBusy = true
        defer { visibilityBusy = false }
        do {
            let updated = try await store.setVisibility(service.id, visibility: next, untilTurnedOff: untilTurnedOff)
            model.showToast(l10n.t(updated.visibility == "public" ? OrbitL10n.Settings.servicesToastNowPublic : OrbitL10n.Settings.servicesToastNowPrivate))
            await model.sharedLinks?.load()
        } catch {
            model.showToast(l10n.t(OrbitL10n.Settings.servicesToastVisibilityFailed), detail: APIClient.failureReason(error), tone: .error)
        }
    }

    private func undoLastRestore() async {
        guard let store = model.services, let undoID = service.backup.restore?.undoBackupId else { return }
        do {
            try await store.restore(service.id, backupId: undoID)
        } catch {
            model.showToast(l10n.t(OrbitL10n.Settings.servicesToastActionFailed), detail: APIClient.failureReason(error), tone: .error)
        }
    }

    private func runRollback() async {
        guard let store = model.services else { return }
        do {
            try await store.rollback(service.id)
        } catch {
            model.showToast(l10n.t(OrbitL10n.Settings.servicesToastActionFailed), detail: APIClient.failureReason(error), tone: .error)
        }
    }

    private func openAppURL() async {
        guard let store = model.services else { return }
        do {
            let url = try await store.openableURL(for: service)
            openURL(url)
        } catch {
            model.showToast(APIClient.failureReason(error), tone: .error)
        }
    }

    private func loadLogs(initial: Bool) async {
        guard let store = model.services else { return }
        if initial {
            logsLoading = true
            logsError = nil
        }
        defer { logsLoading = false }
        do {
            logsText = try await store.fetchLogs(service, chosen: chosenLogComponent)
            logsError = nil
        } catch is CancellationError {
        } catch {
            logsError = APIClient.failureReason(error)
        }
    }
}

// MARK: - Fact container & Configuration section

private struct MacAppFactBox<Content: View>: View {
    @ViewBuilder let content: Content

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            content
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
    }
}

private struct MacAppFactRow<Trailing: View>: View {
    let title: String
    let detail: String?
    let first: Bool
    @ViewBuilder let trailing: () -> Trailing

    init(title: String, detail: String? = nil, first: Bool, @ViewBuilder trailing: @escaping () -> Trailing = { EmptyView() }) {
        self.title = title
        self.detail = detail
        self.first = first
        self.trailing = trailing
    }

    var body: some View {
        HStack(alignment: .top, spacing: 8) {
            VStack(alignment: .leading, spacing: 2) {
                Text(title)
                    .font(.orbitSubtext.weight(.medium))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                if let detail, !detail.isEmpty {
                    Text(detail)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            trailing()
        }
        .padding(10)
        .overlay(alignment: .top) {
            if !first { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
        }
    }
}

/// Environment variables and write-only secrets per component, mirroring web's `AppConfiguration.tsx`.
private struct MacAppConfigurationSection: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    let service: HostedService
    let canManage: Bool
    let canWork: Bool
    let restarting: Bool
    let onRestart: () -> Void

    var body: some View {
        let pending = service.pendingChanges
        let changedComponents = Array(Set(pending.map(\.component))).sorted()
        let changedLines = changedComponents.map { comp in
            let names = pending.filter { $0.component == comp }.map(\.name)
            return "\(comp): \(AccountServices.listText(names, l10n: l10n))"
        }
        let existingNames = Set(service.components.map(\.name))
        let orphanComponents = Array(Set(service.secrets.map(\.component)).subtracting(existingNames)).sorted()

        VStack(alignment: .leading, spacing: 12) {
            Text(l10n.t(OrbitL10n.Settings.servicesSectionConfig))
                .font(.orbitSubtext.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.text1)

            if !pending.isEmpty {
                let desc = l10n.t(pending.count == 1 ? OrbitL10n.Settings.servicesPendingDescOne : OrbitL10n.Settings.servicesPendingDescMany,
                                  ["changes": .text(changedLines.joined(separator: ". "))])
                HStack(alignment: .top, spacing: 10) {
                    VStack(alignment: .leading, spacing: 3) {
                        Text(l10n.t(OrbitL10n.Settings.servicesPendingTitle))
                            .font(.orbitSubtext.weight(.semibold))
                            .foregroundStyle(OrbitTokens.Palette.text1)
                        Text(desc)
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    Button(l10n.t(OrbitL10n.Settings.servicesRestartApp), action: onRestart)
                        .buttonStyle(MacWebButtonStyle(small: true))
                        .disabled(!canWork || restarting)
                }
                .padding(12)
                .background(OrbitTokens.Palette.warningBg, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.warningBorder, lineWidth: 1))
            }

            if service.state != "RUNNING" {
                Text(l10n.t(OrbitL10n.Settings.servicesChangesApplyNextStart))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }

            ForEach(service.components) { component in
                VStack(alignment: .leading, spacing: 10) {
                    Text(component.name)
                        .font(.orbitSubtext.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    if component.preset != nil {
                        Text(l10n.t(OrbitL10n.Settings.servicesPresetManagedNote, ["component": .text(component.name)]))
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                    } else {
                        MacComponentVariablesGroup(service: service, component: component, canWrite: canWork)
                        MacComponentSecretsGroup(service: service, component: component, canWrite: canManage)
                    }
                }
                .padding(12)
                .background(OrbitTokens.Palette.bgSubtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                    .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
            }

            ForEach(orphanComponents, id: \.self) { compName in
                VStack(alignment: .leading, spacing: 8) {
                    Text(compName)
                        .font(.orbitSubtext.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text(l10n.t(OrbitL10n.Settings.servicesRemovedComponentSecretsNote, ["component": .text(compName)]))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                    let secrets = service.secrets.filter { $0.component == compName }.map {
                        ServiceComponentSecret(name: $0.name, required: false, set: $0.set)
                    }
                    MacAppFactBox {
                        ForEach(Array(secrets.enumerated()), id: \.element.name) { idx, secret in
                            MacComponentSecretRow(serviceID: service.id, componentName: compName, secret: secret, canWrite: canManage, first: idx == 0)
                        }
                    }
                }
                .padding(12)
                .background(OrbitTokens.Palette.bgSubtle, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            }
        }
    }
}

private struct MacComponentVariablesGroup: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    let service: HostedService
    let component: ServiceComponent
    let canWrite: Bool

    @State private var adding = false
    @State private var editingKey: String?
    @State private var draftName = ""
    @State private var draftValue = ""
    @State private var formError: String?
    @State private var saving = false
    @State private var pendingRemoveKey: String?

    var body: some View {
        let keys = component.environment.keys.sorted()
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(l10n.t(OrbitL10n.Settings.servicesEnvTitle))
                    .font(.orbitNote.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Spacer()
                if !adding && editingKey == nil && canWrite {
                    Button(l10n.t(OrbitL10n.Settings.servicesAdd)) {
                        draftName = ""
                        draftValue = ""
                        formError = nil
                        adding = true
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .accessibilityLabel(l10n.t(OrbitL10n.Settings.servicesEnvAddAria, ["component": .text(component.name)]))
                }
            }
            Text(l10n.t(OrbitL10n.Settings.servicesEnvNote))
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .fixedSize(horizontal: false, vertical: true)

            if !keys.isEmpty {
                MacAppFactBox {
                    ForEach(Array(keys.enumerated()), id: \.element) { idx, key in
                        let value = component.environment[key] ?? ""
                        if editingKey == key {
                            variableForm(fixedKey: key)
                                .padding(10)
                                .overlay(alignment: .top) {
                                    if idx > 0 { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
                                }
                        } else {
                            HStack(alignment: .top, spacing: 8) {
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(key)
                                        .font(.orbitMonoCompact)
                                        .foregroundStyle(OrbitTokens.Palette.text1)
                                    Text(value.isEmpty ? l10n.t(OrbitL10n.Settings.servicesEnvEmptyValue) : value)
                                        .font(.orbitMonoFine)
                                        .foregroundStyle(OrbitTokens.Palette.text2)
                                        .textSelection(.enabled)
                                }
                                .frame(maxWidth: .infinity, alignment: .leading)
                                if canWrite {
                                    HStack(spacing: 6) {
                                        Button(l10n.t(OrbitL10n.Common.edit)) {
                                            adding = false
                                            editingKey = key
                                            draftName = key
                                            draftValue = value
                                            formError = nil
                                        }
                                        .buttonStyle(MacWebButtonStyle(small: true))
                                        Button(l10n.t(OrbitL10n.Settings.servicesRemove)) {
                                            pendingRemoveKey = key
                                        }
                                        .buttonStyle(MacWebButtonStyle(kind: .danger, small: true))
                                    }
                                }
                            }
                            .padding(10)
                            .overlay(alignment: .top) {
                                if idx > 0 { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
                            }
                        }
                    }
                }
            } else if !adding {
                Text(l10n.t(OrbitL10n.Settings.servicesEnvEmpty))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }

            if adding {
                MacAppFactBox {
                    variableForm(fixedKey: nil).padding(10)
                }
            }
        }
        .orbitConfirmation({ key in l10n.t(OrbitL10n.Settings.servicesRemoveFromComponentTitle, ["name": .text(key), "component": .text(component.name)]) },
                           isPresented: Binding(get: { pendingRemoveKey != nil }, set: { if !$0 { pendingRemoveKey = nil } }),
                           presenting: pendingRemoveKey) { key in
            Button(l10n.t(OrbitL10n.Settings.servicesRemove), role: .destructive) {
                Task { await removeVariable(key) }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: { _ in
            EmptyView()
        }
    }

    private func variableForm(fixedKey: String?) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            if let fixedKey {
                Text(fixedKey)
                    .font(.orbitMonoCompact)
                    .foregroundStyle(OrbitTokens.Palette.text1)
            } else {
                TextField("NAME", text: $draftName)
                    .textFieldStyle(.roundedBorder)
                    .font(.orbitMonoCompact)
            }
            TextEditor(text: $draftValue)
                .font(.orbitMonoCompact)
                .frame(minHeight: 54, maxHeight: 120)
                .overlay(RoundedRectangle(cornerRadius: 6, style: .continuous).strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
            if let formError {
                Text(formError)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.error)
            }
            HStack(spacing: 8) {
                Button(fixedKey != nil ? l10n.t(OrbitL10n.Common.save) : l10n.t(OrbitL10n.Settings.servicesEnvAddSubmit)) {
                    Task { await saveVariable(fixedKey: fixedKey) }
                }
                .buttonStyle(MacWebButtonStyle(kind: .primary, small: true))
                .disabled(saving)
                Button(l10n.t(OrbitL10n.Common.cancel)) {
                    adding = false
                    editingKey = nil
                    formError = nil
                }
                .buttonStyle(MacWebButtonStyle(small: true))
                .disabled(saving)
            }
        }
    }

    private func saveVariable(fixedKey: String?) async {
        guard let store = model.services else { return }
        let wanted = (fixedKey ?? draftName).trimmingCharacters(in: .whitespacesAndNewlines)
        if fixedKey == nil {
            if !AccountServices.isValidVariableName(wanted) {
                formError = l10n.t(OrbitL10n.Settings.servicesEnvBadName)
                return
            }
            if component.environment[wanted] != nil {
                formError = l10n.t(OrbitL10n.Settings.servicesEnvAlreadyHas, ["component": .text(component.name), "name": .text(wanted)])
                return
            }
            if component.secrets.contains(where: { $0.name == wanted }) {
                formError = l10n.t(OrbitL10n.Settings.servicesEnvIsSecret, ["component": .text(component.name), "name": .text(wanted)])
                return
            }
        }
        saving = true
        defer { saving = false }
        do {
            let val = draftValue
            try await store.updateEnvironment(service.id, component: component.name) { env in
                env[wanted] = val
            }
            adding = false
            editingKey = nil
            formError = nil
        } catch {
            formError = APIClient.failureReason(error)
        }
    }

    private func removeVariable(_ key: String) async {
        guard let store = model.services else { return }
        do {
            try await store.updateEnvironment(service.id, component: component.name) { env in
                env.removeValue(forKey: key)
            }
        } catch {
            model.showToast(APIClient.failureReason(error), tone: .error)
        }
    }
}

private struct MacComponentSecretsGroup: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    let service: HostedService
    let component: ServiceComponent
    let canWrite: Bool

    @State private var adding = false
    @State private var draftName = ""
    @State private var draftValue = ""
    @State private var formError: String?
    @State private var saving = false

    var body: some View {
        let totalCount = component.setByOrbit.count + component.secrets.count
        VStack(alignment: .leading, spacing: 8) {
            HStack {
                Text(l10n.t(OrbitL10n.Settings.servicesSecretsTitle))
                    .font(.orbitNote.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Spacer()
                if !adding && canWrite {
                    Button(l10n.t(OrbitL10n.Settings.servicesAdd)) {
                        draftName = ""
                        draftValue = ""
                        formError = nil
                        adding = true
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .accessibilityLabel(l10n.t(OrbitL10n.Settings.servicesSecretsAddAria, ["component": .text(component.name)]))
                }
            }
            Text(l10n.t(OrbitL10n.Settings.servicesSecretsNote))
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .fixedSize(horizontal: false, vertical: true)

            if totalCount > 0 {
                MacAppFactBox {
                    ForEach(Array(component.setByOrbit.enumerated()), id: \.element) { idx, name in
                        HStack {
                            Text(name)
                                .font(.orbitMonoCompact)
                                .foregroundStyle(OrbitTokens.Palette.text1)
                            Spacer()
                            Text(l10n.t(OrbitL10n.Settings.servicesSecretManagedByOrbit))
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                        }
                        .padding(10)
                        .overlay(alignment: .top) {
                            if idx > 0 { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
                        }
                    }
                    ForEach(Array(component.secrets.enumerated()), id: \.element.name) { idx, secret in
                        MacComponentSecretRow(serviceID: service.id,
                                              componentName: component.name,
                                              secret: secret,
                                              canWrite: canWrite,
                                              first: component.setByOrbit.isEmpty && idx == 0)
                    }
                }
            } else if !adding {
                Text(l10n.t(OrbitL10n.Settings.servicesSecretsEmpty))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text3)
            }

            if adding {
                MacAppFactBox {
                    VStack(alignment: .leading, spacing: 8) {
                        TextField("NAME", text: $draftName)
                            .textFieldStyle(.roundedBorder)
                            .font(.orbitMonoCompact)
                        SecureField(l10n.t(OrbitL10n.Settings.servicesEnvValuePlaceholder), text: $draftValue)
                            .textFieldStyle(.roundedBorder)
                            .font(.orbitMonoCompact)
                        if let formError {
                            Text(formError)
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.error)
                        }
                        HStack(spacing: 8) {
                            Button(l10n.t(OrbitL10n.Settings.servicesSecretAddSubmit)) {
                                Task { await addSecret() }
                            }
                            .buttonStyle(MacWebButtonStyle(kind: .primary, small: true))
                            .disabled(draftValue.isEmpty || saving)
                            Button(l10n.t(OrbitL10n.Common.cancel)) {
                                adding = false
                                draftValue = ""
                                formError = nil
                            }
                            .buttonStyle(MacWebButtonStyle(small: true))
                            .disabled(saving)
                        }
                    }
                    .padding(10)
                }
            }
        }
    }

    private func addSecret() async {
        guard let store = model.services else { return }
        let wanted = draftName.trimmingCharacters(in: .whitespacesAndNewlines)
        if !AccountServices.isValidSecretName(wanted) {
            formError = l10n.t(OrbitL10n.Settings.servicesSecretBadName)
            return
        }
        if component.setByOrbit.contains(wanted) {
            formError = l10n.t(OrbitL10n.Settings.servicesSecretSetByOrbitError, ["name": .text(wanted)])
            return
        }
        if component.secrets.contains(where: { $0.name == wanted && $0.set }) {
            formError = l10n.t(OrbitL10n.Settings.servicesSecretAlreadyHas, ["component": .text(component.name), "name": .text(wanted)])
            return
        }
        if component.environment[wanted] != nil {
            formError = l10n.t(OrbitL10n.Settings.servicesSecretIsEnv, ["component": .text(component.name), "name": .text(wanted)])
            return
        }
        saving = true
        defer { saving = false }
        do {
            try await store.putSecret(service.id, component: component.name, name: wanted, value: draftValue)
            draftValue = ""
            adding = false
            formError = nil
        } catch {
            formError = APIClient.failureReason(error)
        }
    }
}

private struct MacComponentSecretRow: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    let serviceID: String
    let componentName: String
    let secret: ServiceComponentSecret
    let canWrite: Bool
    let first: Bool

    @State private var replacing = false
    @State private var draftValue = ""
    @State private var formError: String?
    @State private var saving = false
    @State private var askingRemove = false

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if replacing {
                Text(secret.name)
                    .font(.orbitMonoCompact)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                SecureField(l10n.t(OrbitL10n.Settings.servicesSecretNewValuePlaceholder), text: $draftValue)
                    .textFieldStyle(.roundedBorder)
                    .font(.orbitMonoCompact)
                if let formError {
                    Text(formError)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.error)
                }
                HStack(spacing: 8) {
                    Button(l10n.t(OrbitL10n.Common.save)) {
                        Task { await replaceSecret() }
                    }
                    .buttonStyle(MacWebButtonStyle(kind: .primary, small: true))
                    .disabled(draftValue.isEmpty || saving)
                    Button(l10n.t(OrbitL10n.Common.cancel)) {
                        replacing = false
                        draftValue = ""
                        formError = nil
                    }
                    .buttonStyle(MacWebButtonStyle(small: true))
                    .disabled(saving)
                }
            } else {
                HStack(alignment: .center, spacing: 8) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(secret.name)
                            .font(.orbitMonoCompact)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                        Text(l10n.t(secret.set ? OrbitL10n.Settings.servicesSecretSet
                                    : secret.required ? OrbitL10n.Settings.servicesSecretMissingRequired
                                    : OrbitL10n.Settings.servicesSecretNotSet))
                            .font(.orbitNote)
                            .foregroundStyle(secret.set ? OrbitTokens.Palette.successSolid : (secret.required ? OrbitTokens.Palette.warning : OrbitTokens.Palette.text3))
                    }
                    .frame(maxWidth: .infinity, alignment: .leading)
                    if canWrite {
                        HStack(spacing: 6) {
                            Button(l10n.t(secret.set ? OrbitL10n.Settings.servicesSecretReplace : OrbitL10n.Settings.servicesSecretSetAction)) {
                                draftValue = ""
                                formError = nil
                                replacing = true
                            }
                            .buttonStyle(MacWebButtonStyle(small: true))
                            if secret.set {
                                Button(l10n.t(OrbitL10n.Settings.servicesRemove)) {
                                    askingRemove = true
                                }
                                .buttonStyle(MacWebButtonStyle(kind: .danger, small: true))
                            }
                        }
                    }
                }
            }
        }
        .padding(10)
        .overlay(alignment: .top) {
            if !first { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
        }
        .orbitConfirmation(l10n.t(OrbitL10n.Settings.servicesRemoveFromComponentTitle, ["name": .text(secret.name), "component": .text(componentName)]),
                           isPresented: $askingRemove) {
            Button(l10n.t(OrbitL10n.Settings.servicesRemove), role: .destructive) {
                Task { await removeSecret() }
            }
            Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}
        } message: {
            Text(l10n.t(secret.required ? OrbitL10n.Settings.servicesSecretRemoveRequiredDesc : OrbitL10n.Settings.servicesSecretRemoveOptionalDesc))
        }
    }

    private func replaceSecret() async {
        guard let store = model.services else { return }
        saving = true
        defer { saving = false }
        do {
            try await store.putSecret(serviceID, component: componentName, name: secret.name, value: draftValue)
            draftValue = ""
            replacing = false
            formError = nil
        } catch {
            formError = APIClient.failureReason(error)
        }
    }

    private func removeSecret() async {
        guard let store = model.services else { return }
        do {
            try await store.deleteSecret(serviceID, component: componentName, name: secret.name)
        } catch {
            model.showToast(APIClient.failureReason(error), tone: .error)
        }
    }
}

// MARK: - Dialog Sheets (`RestoreDialog`, `GrowDiskDialog`, `DeleteDialog`)

private struct MacServiceRestoreSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss

    let service: HostedService

    @State private var list: ServiceBackupList?
    @State private var loadError: String?
    @State private var mode: String = "copy" // "minute" | "copy"
    @State private var chosenDate = Date()
    @State private var copyID: String = ""
    @State private var busy = false
    @State private var submitError: String?

    var body: some View {
        VStack(alignment: .leading, spacing: 16) {
            Text(l10n.t(OrbitL10n.Settings.servicesRestoreDialogTitle, ["name": .text(service.name)]))
                .font(.orbitHeader)
                .foregroundStyle(OrbitTokens.Palette.text1)

            if let list {
                if list.backups.isEmpty {
                    Text(l10n.t(OrbitL10n.Settings.servicesRestoreNoCopies))
                        .font(.orbitSubtext)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                } else {
                    restoreFormContent(list)
                }
            } else if let loadError {
                Text(l10n.t(OrbitL10n.Settings.servicesRestoreLoadError, ["reason": .text(loadError)]))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.error)
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 20)
            }

            if let submitError {
                Text(submitError)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.error)
            }

            HStack {
                Spacer()
                Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() }
                    .buttonStyle(MacWebButtonStyle())
                    .disabled(busy)
                if let list, !list.backups.isEmpty {
                    Button(l10n.t(OrbitL10n.Settings.servicesRestoreSubmit)) {
                        Task { await submit(list) }
                    }
                    .buttonStyle(MacWebButtonStyle(kind: .danger))
                    .disabled(!canSubmit(list) || busy)
                }
            }
        }
        .padding(20)
        .frame(width: 480)
        .task {
            do {
                let loaded = try await model.services?.fetchBackups(service.id)
                list = loaded
                if let loaded {
                    mode = loaded.moments.isEmpty ? "copy" : "minute"
                    if let firstMoment = loaded.moments.first, let d = RelativeTime.parse(firstMoment.to) {
                        chosenDate = d
                    }
                    copyID = loaded.backups.first?.id ?? ""
                }
            } catch {
                loadError = APIClient.failureReason(error)
            }
        }
    }

    @ViewBuilder
    private func restoreFormContent(_ list: ServiceBackupList) -> some View {
        if !list.moments.isEmpty {
            Picker(l10n.t(OrbitL10n.Settings.servicesRestoreFromAria), selection: $mode) {
                Text(l10n.t(OrbitL10n.Settings.servicesRestoreByMinute)).tag("minute")
                Text(l10n.t(OrbitL10n.Settings.servicesRestoreByCopy)).tag("copy")
            }
            .pickerStyle(.segmented)
        }

        if mode == "minute" {
            let reachable = isMinuteReachable(list)
            let ranges = list.moments.map { m in
                l10n.t(OrbitL10n.Settings.servicesRestoreRange, [
                    "from": .text(AccountServices.when(m.from, l10n: l10n)),
                    "to": .text(AccountServices.when(m.to, l10n: l10n)),
                ])
            }.joined(separator: l10n.t(OrbitL10n.Settings.servicesRestoreRangeJoin))

            DatePicker(l10n.t(OrbitL10n.Settings.servicesRestoreGoBackTo),
                       selection: $chosenDate,
                       displayedComponents: [.date, .hourAndMinute])
                .font(.orbitSubtext)
            Text(l10n.t(reachable ? OrbitL10n.Settings.servicesRestoreReachableHint : OrbitL10n.Settings.servicesRestoreUnreachableHint,
                        ["ranges": .text(ranges)]))
                .font(.orbitNote)
                .foregroundStyle(reachable ? OrbitTokens.Palette.text2 : OrbitTokens.Palette.error)
                .fixedSize(horizontal: false, vertical: true)
        } else {
            Picker(l10n.t(OrbitL10n.Settings.servicesRestoreGoBackTo), selection: $copyID) {
                ForEach(list.backups) { one in
                    let totalBytes = one.folders.reduce(0) { $0 + $1.bytes }
                    let suffix = one.kind == "BEFORE_RESTORE" ? l10n.t(OrbitL10n.Settings.servicesRestoreBeforeRestoreNote) : ""
                    Text("\(AccountServices.when(one.dataAt, l10n: l10n)) · \(DriveLogic.storageSize(totalBytes))\(suffix)")
                        .tag(one.id)
                }
            }
            .font(.orbitSubtext)
        }

        let undoText = AccountServices.restoreUndoDescription(offer: list.restoreUndoOffer, action: "restore", l10n: l10n)
        VStack(alignment: .leading, spacing: 4) {
            Text(l10n.t(OrbitL10n.Settings.servicesRestoreWarningTitle))
                .font(.orbitSubtext.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.text1)
            Text(undoText)
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.warningBg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(OrbitTokens.Palette.warningBorder, lineWidth: 1))
    }

    private func isMinuteReachable(_ list: ServiceBackupList) -> Bool {
        list.moments.contains { m in
            guard let from = RelativeTime.parse(m.from), let to = RelativeTime.parse(m.to) else { return false }
            return chosenDate >= from && chosenDate <= to
        }
    }

    private func canSubmit(_ list: ServiceBackupList) -> Bool {
        mode == "copy" ? !copyID.isEmpty : isMinuteReachable(list)
    }

    private func submit(_ list: ServiceBackupList) async {
        guard canSubmit(list), let store = model.services else { return }
        busy = true
        defer { busy = false }
        do {
            if mode == "copy" {
                try await store.restore(service.id, backupId: copyID)
            } else {
                let iso = ISO8601DateFormatter().string(from: chosenDate)
                try await store.restore(service.id, at: iso)
            }
            dismiss()
        } catch {
            submitError = APIClient.failureReason(error)
        }
    }
}

private struct MacServiceGrowDiskSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss

    let service: HostedService

    @State private var sizeText: String
    @State private var busy = false
    @State private var submitError: String?

    init(service: HostedService) {
        self.service = service
        _sizeText = State(initialValue: String(service.diskGiB * 2))
    }

    var body: some View {
        let minimum = service.diskGiB + 1
        let parsed = Int(sizeText.trimmingCharacters(in: .whitespaces))
        let accepted = parsed.map { $0 >= minimum } ?? false

        VStack(alignment: .leading, spacing: 14) {
            Text(l10n.t(OrbitL10n.Settings.servicesGrowDialogTitle, ["name": .text(service.name)]))
                .font(.orbitHeader)
                .foregroundStyle(OrbitTokens.Palette.text1)

            VStack(alignment: .leading, spacing: 6) {
                Text(l10n.t(OrbitL10n.Settings.servicesGrowFieldLabel, ["current": .number(service.diskGiB)]))
                    .font(.orbitSubtext)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                TextField(l10n.t(OrbitL10n.Settings.servicesGrowFieldAria), text: $sizeText)
                    .textFieldStyle(.roundedBorder)
                    .font(.orbitControl)
            }

            if parsed != nil && !accepted {
                Text(l10n.t(OrbitL10n.Settings.servicesGrowMinError, ["min": .number(minimum)]))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.error)
            }

            VStack(alignment: .leading, spacing: 4) {
                Text(l10n.t(OrbitL10n.Settings.servicesGrowWarningTitle))
                    .font(.orbitSubtext.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Text(l10n.t(service.state == "STOPPED" ? OrbitL10n.Settings.servicesGrowWarningStopped : OrbitL10n.Settings.servicesGrowWarningRunning))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(OrbitTokens.Palette.warningBg, in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous).strokeBorder(OrbitTokens.Palette.warningBorder, lineWidth: 1))

            if let submitError {
                Text(submitError)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.error)
            }

            HStack {
                Spacer()
                Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() }
                    .buttonStyle(MacWebButtonStyle())
                    .disabled(busy)
                Button(l10n.t(service.state == "STOPPED" ? OrbitL10n.Settings.servicesGrowSubmitStopped : OrbitL10n.Settings.servicesGrowSubmitRunning)) {
                    if let size = parsed, accepted {
                        Task { await submit(size) }
                    }
                }
                .buttonStyle(MacWebButtonStyle(kind: .danger))
                .disabled(!accepted || busy)
            }
        }
        .padding(20)
        .frame(width: 440)
    }

    private func submit(_ size: Int) async {
        guard let store = model.services else { return }
        busy = true
        defer { busy = false }
        do {
            try await store.growDisk(service.id, diskGiB: size)
            dismiss()
        } catch {
            submitError = APIClient.failureReason(error)
        }
    }
}

private struct MacServiceDeleteSheet: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss

    let service: HostedService
    let onDeleted: () -> Void

    @State private var typed = ""
    @State private var busy = false
    @State private var submitError: String?

    var body: some View {
        let parts = service.components.count
        let kept = service.backup.lastGoodAt != nil
        let bodyText = parts == 1
            ? l10n.t(OrbitL10n.Settings.servicesDeleteBodyOne)
            : parts == 2
                ? l10n.t(OrbitL10n.Settings.servicesDeleteBodyTwo)
                : l10n.t(OrbitL10n.Settings.servicesDeleteBodyMany, ["count": .number(parts)])
        let retentionISO = ISO8601DateFormatter().string(from: Date().addingTimeInterval(30 * 24 * 60 * 60))

        VStack(alignment: .leading, spacing: 14) {
            Text(l10n.t(OrbitL10n.Settings.servicesDeleteDialogTitle, ["name": .text(service.name)]))
                .font(.orbitHeader)
                .foregroundStyle(OrbitTokens.Palette.text1)

            Text(bodyText)
                .font(.orbitSubtext)
                .foregroundStyle(OrbitTokens.Palette.text2)
                .fixedSize(horizontal: false, vertical: true)

            VStack(alignment: .leading, spacing: 4) {
                Text(kept
                     ? l10n.t(OrbitL10n.Settings.servicesDeleteBackupsKeptTitle, ["date": .text(AccountServices.when(retentionISO, l10n: l10n))])
                     : l10n.t(OrbitL10n.Settings.servicesDeleteNoBackupTitle))
                    .font(.orbitSubtext.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                Text(l10n.t(kept ? OrbitL10n.Settings.servicesDeleteBackupsKeptDesc : OrbitL10n.Settings.servicesDeleteNoBackupDesc))
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.text2)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .padding(12)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(kept ? OrbitTokens.Palette.brandTint : OrbitTokens.Palette.warningBg,
                        in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 8, style: .continuous)
                .strokeBorder(kept ? OrbitTokens.Palette.brandBorder : OrbitTokens.Palette.warningBorder, lineWidth: 1))

            VStack(alignment: .leading, spacing: 6) {
                MacRichSegmentsText(segments: l10n.segments(OrbitL10n.Settings.servicesDeleteTypeConfirm, ["name": .text(service.name)]),
                                    baseFont: .orbitSubtext,
                                    boldFont: .orbitSubtext.weight(.semibold))
                    .foregroundStyle(OrbitTokens.Palette.text1)
                TextField(l10n.t(OrbitL10n.Settings.servicesDeleteAppNameAria), text: $typed)
                    .textFieldStyle(.roundedBorder)
                    .font(.orbitControl)
            }

            if let submitError {
                Text(submitError)
                    .font(.orbitNote)
                    .foregroundStyle(OrbitTokens.Palette.error)
            }

            HStack {
                Spacer()
                Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() }
                    .buttonStyle(MacWebButtonStyle())
                    .disabled(busy)
                Button(l10n.t(OrbitL10n.Settings.servicesDeleteSubmit)) {
                    Task { await submit() }
                }
                .buttonStyle(MacWebButtonStyle(kind: .danger))
                .disabled(typed.trimmingCharacters(in: .whitespacesAndNewlines) != service.name || busy)
            }
        }
        .padding(20)
        .frame(width: 460)
    }

    private func submit() async {
        guard let store = model.services else { return }
        busy = true
        defer { busy = false }
        do {
            try await store.delete(service.id)
            model.showToast(l10n.t(OrbitL10n.Settings.servicesToastDeleted))
            dismiss()
            onDeleted()
        } catch {
            submitError = APIClient.failureReason(error)
        }
    }
}
#endif
