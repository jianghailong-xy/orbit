#if os(macOS)
import SwiftUI
import OrbitKit

// Desktop Wiki management views & slide-over drawers on macOS:
// - `MacWikiActivityPage` (web `.wk-act` + responsive `.wk-act-cards` grid)
// - `MacWikiEntryDrawer` & `MacWikiRunDrawer` (web `.wk-drawer`, 560pt slide-over with Close `×`)
// - `MacWikiJobPage` (server run detail with `Wiki › Activity › <Kind>` crumb)
// - `MacWikiReviewPage` (full-panel desktop review queue showing all cards, centered at 1040pt)
// - `MacWikiSettingsPage` & `MacWikiTrashPage` (full-panel centered 640pt card layout with `Wiki › Settings` crumb)

// MARK: - Activity

struct MacWikiActivityPage: View {
    @Environment(AppModel.self) private var model
    let content: WikiHomeContent
    let spaceName: String
    let banners: [WikiSpaceLogic.ActivityBanner]
    var seen: Double? = nil
    var jobs: [WikiJob]? = nil
    var now: Date = Date()
    var actions = WikiActivityActions()
    @Environment(\.wikiChatBanner) private var chatBanner
    @State private var containerWidth: CGFloat = 0

    private var wide: Bool { containerWidth >= 820 }
    private var newRows: Int { seen.map { content.newRows(seen: $0) } ?? 0 }
    private func isNew(_ at: String?) -> Bool? { seen.map { WikiSeenLog.isNew(at, seen: $0) } }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                HStack(alignment: .firstTextBaseline, spacing: 10) {
                    Text(WikiCopy.activity)
                        .font(.orbitPageTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .accessibilityAddTraits(.isHeader)
                    Spacer(minLength: 0)
                }
                statusBar

                if !banners.isEmpty || chatBanner != nil {
                    VStack(spacing: 8) {
                        ForEach(banners) { banner in
                            bannerStrip(text: banner.text, amber: banner.tone == .amber) {
                                actions.openBanner(banner)
                            }
                        }
                        if let chatBanner {
                            bannerStrip(text: chatBanner, amber: true) { actions.openChat() }
                        }
                    }
                }

                if wide {
                    HStack(alignment: .top, spacing: 16) {
                        VStack(alignment: .leading, spacing: 16) {
                            if content.health?.serverExecutes == true { runsCard }
                            decisionsCard
                            changedCard
                        }
                        .frame(maxWidth: .infinity)
                        usageCard
                            .frame(width: min(360, max(280, containerWidth * 0.28)))
                    }
                } else {
                    VStack(alignment: .leading, spacing: 16) {
                        if content.health?.serverExecutes == true { runsCard }
                        decisionsCard
                        changedCard
                        usageCard
                    }
                }
            }
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            // The crumb is on the window bar: the title starts the card, 16pt under its top edge.
            .padding(.top, 16)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity, alignment: .leading)
        }
        // Not into the top safe area: windowed, that is the window bar's band, where the crumb now sits.
        .background(OrbitTokens.Palette.bgBase, ignoresSafeAreaEdges: [])
        .macWindowBarHeadAbove {
            // Full width, not a centred column: the crumb starts at the page's side.
            MacWikiBarCrumb(items: [
                .init(WikiCopy.title) { model.nav.popToRoot() },
                .init(WikiCopy.activity),
            ], columnWidth: .infinity)
        }
        .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { w in
            if abs(w - containerWidth) > 1 { containerWidth = w }
        }
    }

    private var statusBar: some View {
        let parts = content.statusParts(now: now, narrow: false)
        return Text(wikiStatusText(parts))
            .help(parts.compactMap(\.hint).joined(separator: " "))
            .font(.orbitNote)
            .foregroundStyle(OrbitTokens.Palette.text2)
            .fixedSize(horizontal: false, vertical: true)
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
            .environment(\.openURL, OpenURLAction { url in
                switch url {
                case wikiStatusSettingsURL:
                    actions.openSettings()
                case wikiStatusRunURL:
                    if let job = content.health?.maintenance.lastRun?.jobId {
                        actions.openJob(job)
                    } else if let session = content.health?.maintenance.lastRun?.sessionId {
                        actions.openSession(session)
                    }
                default:
                    return .leaving(url)
                }
                return .handled
            })
    }

    private func bannerStrip(text: String, amber: Bool, action: @escaping () -> Void) -> some View {
        let accent = amber ? OrbitTokens.Palette.warningSolid : OrbitTokens.Palette.brand
        return Button(action: action) {
            HStack(spacing: 9) {
                Circle().fill(accent).frame(width: 7, height: 7)
                Text(text)
                    .font(.orbitListTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .lineLimit(1)
                Spacer(minLength: 8)
                Image(systemName: "chevron.right")
                    .font(.orbitChevron)
                    .foregroundStyle(OrbitTokens.Palette.text4)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(accent.opacity(0.09), in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
                .strokeBorder(accent.opacity(0.28), lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private var runsCard: some View {
        MacWikiCard {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(WikiRunsCopy.runs)
                        .font(.orbitCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    if let model = content.health?.systemModel {
                        Text(WikiRunsCopy.systemModelLabel(model.model))
                            .font(.orbitLabel)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .lineLimit(1)
                        WikiModelStateText(model: model).font(.orbitLabel)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                Divider().overlay(OrbitTokens.Palette.borderSubtle)
                if let jobs, !jobs.isEmpty {
                    ForEach(Array(jobs.enumerated()), id: \.element.id) { index, job in
                        if index > 0 { Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18) }
                        MacWikiHoverRow(verticalPadding: 10, horizontalPadding: 18) {
                            actions.openJob(job.id)
                        } label: {
                            HStack(spacing: 8) {
                                WikiRunListRow(row: WikiRunsLogic.row(job, now: now), tier: WikiRunsLogic.tier(job))
                                Image(systemName: "chevron.right")
                                    .font(.orbitChevron)
                                    .foregroundStyle(OrbitTokens.Palette.text4)
                            }
                        }
                    }
                } else {
                    Text(WikiRunsCopy.none)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(18)
                }
            }
        }
    }

    private var decisionsCard: some View {
        MacWikiCard {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(WikiCopy.recentDecisions)
                        .font(.orbitCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text("\(content.recentDecisions.count)")
                        .font(.orbitLabel.weight(.semibold).monospacedDigit())
                        .foregroundStyle(OrbitTokens.Palette.text3)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                Divider().overlay(OrbitTokens.Palette.borderSubtle)
                if content.recentDecisions.isEmpty {
                    Text(WikiCopy.noDecisions)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(18)
                } else {
                    ForEach(Array(content.recentDecisions.enumerated()), id: \.element.id) { index, entry in
                        if index > 0 { Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18) }
                        MacWikiHoverRow(verticalPadding: 9, horizontalPadding: 18) {
                            actions.openEntry(entry.id)
                        } label: {
                            HStack(alignment: .firstTextBaseline, spacing: 12) {
                                Text(entry.validFrom.map { String($0.prefix(10)) } ?? "")
                                    .font(.orbitMono)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                    .frame(width: 76, alignment: .leading)
                                VStack(alignment: .leading, spacing: 2) {
                                    Text(entry.displayTitle)
                                        .font(.orbitListTitle)
                                        .strikethrough(entry.isEnded)
                                        .foregroundStyle(entry.isEnded ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text1)
                                        .lineLimit(1)
                                    if let summary = entry.summary, !summary.isEmpty {
                                        Text(summary)
                                            .font(.orbitNote)
                                            .foregroundStyle(OrbitTokens.Palette.text2)
                                            .lineLimit(1)
                                    }
                                }
                                Spacer(minLength: 8)
                                if let status = entry.status {
                                    WikiBadge(text: WikiCopy.statusLabel(status),
                                              tone: status == .active ? .green : .muted)
                                }
                            }
                        }
                    }
                }
            }
        }
    }

    private var changedCard: some View {
        MacWikiCard {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(WikiCopy.recentlyChanged)
                        .font(.orbitCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    if newRows > 0 {
                        HStack(spacing: 4) {
                            Circle().fill(OrbitTokens.Palette.brand).frame(width: 6, height: 6)
                            Text(WikiCopy.newSinceLastLooked(newRows))
                                .font(.orbitLabel.weight(.semibold))
                        }
                        .foregroundStyle(OrbitTokens.Palette.brand)
                    }
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                Divider().overlay(OrbitTokens.Palette.borderSubtle)
                if content.recentlyChanged.isEmpty {
                    Text(WikiCopy.noChanges)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(18)
                } else {
                    ForEach(Array(content.recentRows.enumerated()), id: \.element.id) { index, row in
                        if index > 0 { Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18) }
                        recentRowView(row)
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func recentRowView(_ row: WikiModeLogic.RecentRow) -> some View {
        switch row {
        case .op(let item):
            let ended = item.status == .retired || item.status == .superseded || item.status == .rejected
            let marked = item.appliedByMode != nil && !ended && (item.trust == .auto || item.trust == .unreviewed)
            MacWikiHoverRow(verticalPadding: 9, horizontalPadding: 18) {
                if let id = item.entryId { actions.openEntry(id) }
            } label: {
                HStack(alignment: .top, spacing: 10) {
                    if let fresh = isNew(item.at) {
                        Circle()
                            .fill(fresh ? OrbitTokens.Palette.brand : OrbitTokens.Palette.border)
                            .frame(width: 7, height: 7)
                            .padding(.top, 5)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(WikiLogic.changeVerb(item))
                                .font(.orbitLabel.weight(.semibold))
                                .foregroundStyle(OrbitTokens.Palette.text2)
                            if marked, let trust = item.trust {
                                WikiBadge(text: WikiCopy.trustLabel(trust), tone: WikiLogic.trustTone(trust))
                            }
                            Spacer(minLength: 8)
                            if let at = item.at, let rel = RelativeTime.format(at, now: now) {
                                Text(rel).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                            }
                        }
                        Text(item.title ?? "—")
                            .font(.orbitListTitle)
                            .strikethrough(ended)
                            .foregroundStyle(ended ? OrbitTokens.Palette.text3 : OrbitTokens.Palette.text1)
                            .lineLimit(1)
                        if let note = WikiLogic.changeNote(item), !note.isEmpty {
                            Text(note).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3).lineLimit(1)
                        }
                    }
                }
            }
            .disabled(item.entryId == nil)
        case .run(let changesetId, let origin, let at, let items):
            let summary = content.run(changesetId).map(WikiModeLogic.runSummary)
            let line = ([WikiModeCopy.appliedChanges(summary?.applied ?? items.count)]
                + (summary.map(WikiModeLogic.runCounts) ?? [])).joined(separator: " · ")
            MacWikiHoverRow(verticalPadding: 9, horizontalPadding: 18) {
                actions.openRun(changesetId)
            } label: {
                HStack(alignment: .top, spacing: 10) {
                    if let fresh = isNew(at) {
                        Circle()
                            .fill(fresh ? OrbitTokens.Palette.brand : OrbitTokens.Palette.border)
                            .frame(width: 7, height: 7)
                            .padding(.top, 5)
                    }
                    VStack(alignment: .leading, spacing: 2) {
                        HStack(spacing: 6) {
                            Text(WikiModeCopy.originWord(origin))
                                .font(.orbitListTitle.weight(.semibold))
                                .foregroundStyle(OrbitTokens.Palette.text1)
                            Spacer(minLength: 8)
                            if let at, let rel = RelativeTime.format(at, now: now) {
                                Text(rel).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                            }
                        }
                        Text(line)
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .lineLimit(1)
                    }
                }
            }
        }
    }

    private var usageCard: some View {
        MacWikiCard {
            VStack(alignment: .leading, spacing: 0) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(WikiCopy.agentsUsed)
                        .font(.orbitCardTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text(WikiCopy.agentsUsedHint)
                        .font(.orbitLabel)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                    Spacer(minLength: 0)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                Divider().overlay(OrbitTokens.Palette.borderSubtle)
                if content.usedThisWeek, let usage = content.space.usage {
                    VStack(alignment: .leading, spacing: 14) {
                        HStack(spacing: 24) {
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(usage.sessionsPushed ?? 0)")
                                    .font(.orbitMachineName.monospacedDigit())
                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                Text(WikiCopy.sessionsReceived)
                                    .font(.orbitLabel)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                            }
                            VStack(alignment: .leading, spacing: 2) {
                                Text("\(usage.searches ?? 0)")
                                    .font(.orbitMachineName.monospacedDigit())
                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                Text(WikiCopy.searches)
                                    .font(.orbitLabel)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                            }
                            Spacer(minLength: 0)
                        }
                        if !content.mostUsed.isEmpty {
                            let widest = max(1, content.mostUsed.first?.total ?? 1)
                            VStack(alignment: .leading, spacing: 8) {
                                Text("Most used")
                                    .font(.orbitLabel.weight(.semibold))
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                ForEach(content.mostUsed) { used in
                                    Button { actions.openEntry(used.entryId) } label: {
                                        VStack(alignment: .leading, spacing: 3) {
                                            Text(used.title ?? used.entryId)
                                                .font(.orbitListSubtitle)
                                                .foregroundStyle(OrbitTokens.Palette.text1)
                                                .lineLimit(1)
                                            HStack(spacing: 8) {
                                                GeometryReader { geo in
                                                    RoundedRectangle(cornerRadius: 3)
                                                        .fill(OrbitTokens.Palette.brand.opacity(0.28))
                                                        .frame(width: max(8, geo.size.width * CGFloat(used.total ?? 0) / CGFloat(widest)),
                                                               height: 6)
                                                }
                                                .frame(height: 6)
                                                Text("\(used.total ?? 0)×")
                                                    .font(.orbitFine.monospacedDigit())
                                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                            }
                                        }
                                        .contentShape(Rectangle())
                                    }
                                    .buttonStyle(.plain)
                                }
                            }
                        }
                    }
                    .padding(18)
                } else {
                    Text(WikiCopy.noAgentsYet)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .padding(18)
                }
            }
        }
    }
}

// MARK: - Server Run / Job page

struct MacWikiJobPage: View {
    @Environment(AppModel.self) private var model
    let job: WikiJob
    var now: Date = Date()

    var body: some View {
        let row = WikiRunsLogic.row(job, now: now)
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                Text(row.kind)
                    .font(.orbitPageTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                MacWikiCard {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 8) {
                            WikiRunMark(mark: row.mark)
                            Text(wikiRunStateLine(row, font: .orbitListTitle))
                                .font(.orbitListTitle)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                            Spacer(minLength: 8)
                            Text(row.when).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                        }
                        Text(WikiRunsLogic.foot(job))
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                    }
                    .padding(16)
                }
                if !job.requests.isEmpty {
                    MacWikiCard {
                        VStack(alignment: .leading, spacing: 0) {
                            HStack(spacing: 6) {
                                Text(WikiRunsCopy.callsTitle)
                                    .font(.orbitCardTitle)
                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                Text("\(job.calls.total)")
                                    .font(.orbitLabel.monospacedDigit())
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                Spacer(minLength: 0)
                            }
                            .padding(.horizontal, 16)
                            .padding(.vertical, 12)
                            Divider().overlay(OrbitTokens.Palette.borderSubtle)
                            ForEach(Array(job.requests.enumerated()), id: \.element.id) { index, call in
                                if index > 0 { Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 16) }
                                WikiCallListRow(row: WikiRunsLogic.callRow(call, now: now))
                                    .padding(.horizontal, 16)
                                    .padding(.vertical, 10)
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: 880, alignment: .leading)
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            // The crumb is on the window bar: the title starts the card, 16pt under its top edge.
            .padding(.top, 16)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        // Not into the top safe area: windowed, that is the window bar's band, where the crumb now sits.
        .background(OrbitTokens.Palette.bgBase, ignoresSafeAreaEdges: [])
        .macWindowBarHeadAbove {
            MacWikiBarCrumb(items: [
                .init(WikiCopy.title) { model.nav.popToRoot() },
                .init(WikiCopy.activity) { model.nav.pop() },
                .init(row.kind),
            ], columnWidth: 880)
        }
    }
}

// MARK: - Entry slide-over drawer

struct MacWikiEntryDrawer: View {
    @Environment(AppModel.self) private var model
    let detail: WikiEntryDetail
    var now: Date = Date()
    var sessionTitle: (String) -> String? = { _ in nil }
    var sourceTitle: (WikiSource) -> String? = { _ in nil }
    var busy = false
    var actions = WikiEntryActions()

    private var entry: WikiEntry { detail.entry }

    var body: some View {
        VStack(spacing: 0) {
            // Drawer header (`.wk-drawer .tdp-head`)
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 6) {
                        HStack(spacing: 5) {
                            Image(systemName: WikiGlyph.kind(entry.kind))
                                .foregroundStyle(WikiGlyph.kindTone(entry.kind))
                            Text(entry.kind.map(WikiCopy.kindLabel) ?? "")
                                .fontWeight(.semibold)
                            let topics = (entry.topics ?? []).joined(separator: " · ")
                            if !topics.isEmpty {
                                Text("· \(topics)").foregroundStyle(OrbitTokens.Palette.text3).lineLimit(1)
                            }
                        }
                        .font(.orbitLabel)
                        Text(entry.displayTitle)
                            .font(.orbitWikiDrawerTitle)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .strikethrough(entry.isEnded)
                            .fixedSize(horizontal: false, vertical: true)
                            .textSelection(.enabled)
                    }
                    Spacer(minLength: 8)
                    HStack(spacing: 6) {
                        if WikiModeLogic.answerable(status: entry.status, trust: entry.trust) {
                            if WikiModeLogic.canConfirm(status: entry.status, trust: entry.trust) {
                                Button(action: actions.confirm) {
                                    Label(WikiModeCopy.confirm, systemImage: "checkmark")
                                }
                                .buttonStyle(MacWebButtonStyle(kind: .primary, small: true))
                                .disabled(busy)
                            }
                            Menu {
                                Section(WikiModeCopy.rejectOnRecord) {
                                    ForEach(WikiRejectReason.allCases, id: \.self) { reason in
                                        Button(WikiCopy.rejectReasonLabel(reason)) { actions.reject(reason) }
                                    }
                                }
                            } label: {
                                HStack(spacing: 4) {
                                    Text(WikiCopy.reject)
                                    Image(systemName: "chevron.down").font(.orbitChevronFine)
                                }
                                .font(.orbitLabel)
                                .foregroundStyle(OrbitTokens.Palette.errorSolid)
                                .padding(.horizontal, 8)
                                .frame(height: 24)
                                .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                                    .strokeBorder(OrbitTokens.Palette.errorSolid.opacity(0.4), lineWidth: 1))
                                .contentShape(Rectangle())
                            }
                            .menuStyle(.button)
                            .buttonStyle(.plain)
                            .menuIndicator(.hidden)
                            .disabled(busy)
                        }
                        Button(WikiCopy.edit, action: actions.edit)
                            .buttonStyle(MacWebButtonStyle(kind: .bordered, small: true))
                            .disabled(busy)
                        Menu {
                            Button(action: actions.supersede) {
                                Label(WikiCopy.supersede, systemImage: "arrow.left.arrow.right")
                            }
                            Button(role: .destructive, action: actions.retire) {
                                Label(WikiCopy.retire, systemImage: "trash")
                            }
                            Divider()
                            Button(action: actions.copyLink) {
                                Label(WikiCopy.copyLink, systemImage: "link")
                            }
                        } label: {
                            Image(systemName: "ellipsis")
                                .font(.orbitSubtext)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .frame(width: 26, height: 24)
                                .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                                    .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
                                .contentShape(Rectangle())
                        }
                        .menuStyle(.button)
                        .buttonStyle(.plain)
                        .menuIndicator(.hidden)
                        .disabled(busy)
                        .accessibilityLabel("More actions")

                        Button { model.nav.pop() } label: {
                            Image(systemName: "xmark")
                                .font(.orbitSubtext)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                                .frame(width: 26, height: 24)
                                .contentShape(Rectangle())
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel("Close")
                    }
                }
                HStack(spacing: 6) {
                    if let trust = entry.trust, trust != .unknown {
                        WikiBadge(text: WikiCopy.trustLabel(trust), tone: WikiLogic.trustTone(trust),
                                  symbol: trust == .confirmed ? "checkmark" : nil)
                    }
                    if let mark = WikiLogic.anchorMark(state: entry.anchorState, checkedRef: entry.anchorCheckedRef) {
                        WikiBadge(text: mark.word, tone: mark.tone,
                                  symbol: mark.tone == .green ? "checkmark" : "exclamationmark.triangle")
                    }
                    if entry.pinned == true { WikiBadge(text: WikiCopy.pinned, tone: .muted) }
                    if entry.tainted == true { WikiBadge(text: WikiCopy.webDerived, tone: .amber) }
                }
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 16)
            Divider().overlay(OrbitTokens.Palette.borderSubtle)

            ScrollView {
                VStack(alignment: .leading, spacing: 0) {
                    if let banner = WikiModeLogic.banner(status: entry.status, trust: entry.trust, tainted: entry.tainted == true) {
                        markBanner(banner)
                            .padding(.horizontal, 20)
                            .padding(.top, 14)
                    }
                    drawerSection(WikiLogic.EntrySection.details.title) {
                        let rows = WikiLogic.fieldRows(kind: entry.kind, fields: entry.fields)
                        VStack(alignment: .leading, spacing: 10) {
                            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                                HStack(alignment: .top, spacing: 12) {
                                    Text(row.label)
                                        .font(.orbitNote)
                                        .foregroundStyle(OrbitTokens.Palette.text3)
                                        .frame(width: 96, alignment: .leading)
                                    VStack(alignment: .leading, spacing: 3) {
                                        ForEach(Array(row.lines.enumerated()), id: \.offset) { _, line in
                                            Text(line)
                                                .font(.orbitListSubtitle)
                                                .foregroundStyle(OrbitTokens.Palette.text1)
                                                .fixedSize(horizontal: false, vertical: true)
                                                .textSelection(.enabled)
                                        }
                                    }
                                    .frame(maxWidth: .infinity, alignment: .leading)
                                }
                            }
                        }
                    }
                    drawerSection(WikiLogic.EntrySection.sources.title, count: detail.sources.count) {
                        if detail.sources.isEmpty {
                            Text(WikiCopy.noSources).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
                        } else {
                            VStack(alignment: .leading, spacing: 10) {
                                ForEach(detail.sources) { source in sourceCard(source) }
                            }
                        }
                    }
                    drawerSection(WikiLogic.EntrySection.anchors.title, count: entry.anchors?.count ?? 0) {
                        let anchors = entry.anchors ?? []
                        if anchors.isEmpty {
                            Text(WikiCopy.noAnchors).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
                        } else {
                            VStack(alignment: .leading, spacing: 8) {
                                ForEach(Array(anchors.enumerated()), id: \.offset) { _, anchor in
                                    let mark = WikiLogic.anchorStateMark(anchor)
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(WikiLogic.anchorLabel(anchor))
                                            .font(.orbitMono)
                                            .foregroundStyle(OrbitTokens.Palette.text1)
                                            .textSelection(.enabled)
                                        if WikiLogic.anchorDeferred(anchor) {
                                            Text(WikiCopy.anchorDeferred).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                                        }
                                        Text(mark.tone == .green ? "✓ \(mark.word)" : mark.word)
                                            .font(.orbitFine.weight(.semibold))
                                            .foregroundStyle(WikiPalette.color(mark.tone))
                                    }
                                }
                                Text(WikiCopy.anchorsNote)
                                    .font(.orbitLabel)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                    .padding(.top, 4)
                            }
                        }
                    }
                    drawerSection(WikiLogic.EntrySection.whereUsed.title) {
                        VStack(alignment: .leading, spacing: 8) {
                            if let note = WikiModeLogic.whereUsedNote(status: entry.status, trust: entry.trust) {
                                Text(note).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
                            }
                            if detail.exposure.isEmpty {
                                if WikiModeLogic.whereUsedNote(status: entry.status, trust: entry.trust) == nil {
                                    Text(WikiCopy.noUseYet).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
                                }
                            } else {
                                let pushed = Set(detail.exposure.filter { $0.channel == .push }.compactMap(\.sessionId)).count
                                let fetched = detail.exposure.filter { $0.channel == .get }.count
                                Text(WikiCopy.pushedTo(sessions: pushed, fetched: fetched))
                                    .font(.orbitNote)
                                    .foregroundStyle(OrbitTokens.Palette.text2)
                                ForEach(Array(detail.exposure.prefix(3).enumerated()), id: \.offset) { _, row in
                                    let id = row.sessionId
                                    let title = id.flatMap(sessionTitle) ?? id.map { "Session \($0.prefix(8))" } ?? "A session without an id"
                                    let how = row.channel == .push ? WikiCopy.pushedAtStart : "wiki_get"
                                    let when = row.at.flatMap { RelativeTime.format($0, now: now) }
                                    MacWikiHoverRow(verticalPadding: 6, horizontalPadding: 8) {
                                        if let id { actions.openSession(id) }
                                    } label: {
                                        HStack(spacing: 8) {
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(title).font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text1).lineLimit(1)
                                                Text([how, when].compactMap { $0 }.joined(separator: " · "))
                                                    .font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                                            }
                                            Spacer(minLength: 8)
                                            WikiBadge(text: row.channel == .push ? WikiCopy.pushedBadge : WikiCopy.fetchedBadge, tone: .muted)
                                        }
                                    }
                                    .disabled(id == nil)
                                    .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
                                }
                            }
                        }
                    }
                    drawerSection(WikiLogic.EntrySection.history.title, last: true) {
                        if detail.history.isEmpty {
                            Text(WikiCopy.noHistory).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
                        } else {
                            VStack(alignment: .leading, spacing: 8) {
                                ForEach(Array(detail.history.enumerated()), id: \.offset) { index, rev in
                                    let next = index == 0 ? detail.history.dropFirst().first : nil
                                    let word: String = switch rev.authorKind {
                                    case .owner?:       WikiCopy.historyConfirmedBy
                                    case .maintenance?: WikiCopy.historyMaintenance
                                    case .system?:      WikiCopy.historySystem
                                    default:            WikiCopy.historyProposedBy
                                    }
                                    let number = rev.revision ?? 0
                                    let meta = [rev.createdAt.flatMap { RelativeTime.format($0, now: now) },
                                                next?.revision.map(WikiCopy.compareWith)]
                                        .compactMap { $0 }.joined(separator: " · ")
                                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                                        Text(WikiCopy.revision(number))
                                            .font(.orbitMonoFine.weight(.semibold))
                                            .padding(.horizontal, 6).padding(.vertical, 2)
                                            .background(OrbitTokens.Palette.fillMuted, in: Capsule())
                                        VStack(alignment: .leading, spacing: 2) {
                                            Text(word).font(.orbitListSubtitle.weight(.semibold)).foregroundStyle(OrbitTokens.Palette.text1)
                                            if !meta.isEmpty {
                                                Text(meta).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                                            }
                                        }
                                    }
                                }
                            }
                        }
                    }
                }
            }
        }
        .background(OrbitTokens.Palette.bgBase)
    }

    private func drawerSection<C: View>(_ title: String, count: Int? = nil, last: Bool = false, @ViewBuilder content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 8) {
            HStack(spacing: 6) {
                Text(title).font(.orbitListTitle.weight(.semibold)).foregroundStyle(OrbitTokens.Palette.text1)
                if let count {
                    Text("\(count)").font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                }
            }
            content()
        }
        .padding(.horizontal, 20)
        .padding(.vertical, 14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .overlay(alignment: .bottom) {
            if !last { Divider().overlay(OrbitTokens.Palette.borderSubtle) }
        }
    }

    private func markBanner(_ banner: WikiModeLogic.Banner) -> some View {
        let color = WikiPalette.color(banner.tone)
        return HStack(alignment: .top, spacing: 8) {
            Image(systemName: banner.tone == .amber ? "globe" : banner.tone == .green ? "checkmark.circle" : "info.circle")
                .foregroundStyle(color)
            (Text(banner.lead).bold().foregroundColor(color) + Text(" · " + banner.text))
                .font(.orbitLabel)
                .foregroundStyle(OrbitTokens.Palette.text1)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(color.opacity(0.10), in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
    }

    private func sourceCard(_ source: WikiSource) -> some View {
        let opens = source.kind == .task || (source.kind == .turn && source.locator?["turnId"] != nil)
        let title = sourceTitle(source)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: WikiGlyph.source(source.kind))
                    .font(.orbitLabel)
                    .foregroundStyle(OrbitTokens.Palette.brand)
                Text(source.kind == .turn && opens ? OrbitLinkCopy.typeName(.session) : WikiLogic.sourceWord(source.kind))
                    .font(.orbitLabel.weight(.semibold))
                if title == nil {
                    Text(WikiLogic.sourceRef(source))
                        .font(.orbitMonoFine)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .lineLimit(1)
                }
                Spacer(minLength: 0)
                if opens {
                    Image(systemName: "chevron.right").font(.orbitChevron).foregroundStyle(OrbitTokens.Palette.text4)
                }
            }
            if let title {
                Text(title)
                    .font(.orbitListSubtitle.weight(.semibold))
                    .foregroundStyle(opens ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text1)
                    .lineLimit(2)
            }
            if let quote = source.quote, !quote.isEmpty {
                Text(quote)
                    .font(.orbitMono)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
                Text(source.quoteVerified == true ? WikiCopy.quoteVerified : WikiCopy.quoteUnverified)
                    .font(.orbitFine.weight(.semibold))
                    .foregroundStyle(source.quoteVerified == true ? OrbitTokens.Palette.successSolid : OrbitTokens.Palette.text3)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .padding(10)
        .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
            .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
        .contentShape(Rectangle())
        .onTapGesture {
            guard let ref = source.ref else { return }
            if source.kind == .task { actions.openTask(ref) }
            if source.kind == .turn, opens { actions.openSession(ref) }
        }
    }
}

// MARK: - Run slide-over drawer

struct MacWikiRunDrawer: View {
    @Environment(AppModel.self) private var model
    let run: WikiChangesetView
    var busy = false
    var actions = WikiRunActions()

    private static let shownPerGroup = 4
    @State private var expanded: Set<String> = []
    private var summary: WikiModeLogic.RunSummary { WikiModeLogic.runSummary(run) }

    var body: some View {
        let counted = summary
        VStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 8) {
                HStack(alignment: .top, spacing: 8) {
                    VStack(alignment: .leading, spacing: 4) {
                        Text(WikiModeCopy.runKicker(run.changeset.origin))
                            .font(.orbitLabel.weight(.semibold))
                            .foregroundStyle(OrbitTokens.Palette.text3)
                        Text(WikiModeCopy.appliedChanges(counted.applied))
                            .font(.orbitWikiDrawerTitle)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                        if let at = run.changeset.createdAt {
                            Text(WikiModeLogic.runWhen(at))
                                .font(.orbitLabel)
                                .foregroundStyle(OrbitTokens.Palette.text3)
                        }
                    }
                    Spacer(minLength: 8)
                    Button { model.nav.pop() } label: {
                        Image(systemName: "xmark")
                            .font(.orbitSubtext)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .frame(width: 26, height: 24)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                    .accessibilityLabel("Close")
                }
                HStack(spacing: 8) {
                    Button(action: actions.revert) {
                        Label(WikiModeCopy.revertRun, systemImage: "arrow.uturn.backward")
                    }
                    .buttonStyle(MacWebButtonStyle(kind: .danger, small: true))
                    .disabled(busy || !counted.revertible)
                    if let session = run.changeset.sessionId {
                        Button(WikiModeCopy.openSession) { actions.openSession(session) }
                            .buttonStyle(MacWebButtonStyle(kind: .bordered, small: true))
                    }
                }
                .padding(.top, 2)
            }
            .padding(.horizontal, 20)
            .padding(.vertical, 16)
            Divider().overlay(OrbitTokens.Palette.borderSubtle)

            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(WikiModeLogic.runCounts(counted).joined(separator: "  ·  "))
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                    ForEach(WikiRunPageListLogic.rows(counted)) { item in
                        if case .group(let title, let rows) = item, !rows.isEmpty {
                            let open = expanded.contains(title)
                            VStack(alignment: .leading, spacing: 4) {
                                HStack(spacing: 6) {
                                    Text(title).font(.orbitListTitle.weight(.semibold)).foregroundStyle(OrbitTokens.Palette.text1)
                                    Text("\(rows.count)").font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                                }
                                Divider().overlay(OrbitTokens.Palette.borderSubtle)
                                ForEach(open ? rows : Array(rows.prefix(Self.shownPerGroup))) { row in
                                    runRowView(row)
                                }
                                if rows.count > Self.shownPerGroup {
                                    Button(open ? WikiModeCopy.showLess : WikiModeCopy.showMore(rows.count - Self.shownPerGroup)) {
                                        if open { expanded.remove(title) } else { expanded.insert(title) }
                                    }
                                    .buttonStyle(MacWebButtonStyle(kind: .link, small: true))
                                }
                            }
                        }
                    }
                }
                .padding(20)
            }
        }
        .background(OrbitTokens.Palette.bgBase)
    }

    private func runRowView(_ row: WikiModeLogic.RunRow) -> some View {
        MacWikiHoverRow(verticalPadding: 7, horizontalPadding: 6) {
            if let id = row.entryId { actions.openEntry(id) }
        } label: {
            HStack(spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(row.title).font(.orbitListSubtitle).foregroundStyle(OrbitTokens.Palette.text1).lineLimit(1)
                    if !row.summary.isEmpty {
                        Text(row.summary).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text2).lineLimit(1)
                    }
                }
                Spacer(minLength: 8)
                if let trust = row.trust, trust != .unknown {
                    WikiBadge(text: WikiCopy.trustLabel(trust), tone: WikiLogic.trustTone(trust))
                }
            }
        }
        .clipShape(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous))
    }
}

// MARK: - Review (desktop full list, centered 1040pt)

struct MacWikiReviewPage: View {
    @Environment(AppModel.self) private var model
    let cards: [WikiLogic.ReviewCard]
    var entry: (String) -> WikiEntry? = { _ in nil }
    var now: Date = Date()
    var busy = false
    var actions = WikiReviewActions()

    @State private var tab: WikiLogic.ReviewTab = .all

    private var shown: [WikiLogic.ReviewCard] { WikiLogic.cards(cards, in: tab) }

    private var subtitle: String {
        if cards.isEmpty { return WikiCopy.noReview }
        var line = WikiCopy.proposalsFrom(cards.count, sessions: WikiLogic.proposingSessions(cards))
        if let oldest = WikiLogic.oldestProposal(cards), let ago = RelativeTime.format(oldest, now: now) {
            line += " · " + WikiCopy.oldest(ago)
        }
        return line
    }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(WikiCopy.reviewTitle)
                        .font(.orbitPageTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .accessibilityAddTraits(.isHeader)
                    Text(subtitle)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }

                MacSegmented(
                    options: WikiLogic.ReviewTab.allCases.map { t in
                        MacSegmented.Option(value: t, label: WikiLogic.tabLabel(t, cards: cards))
                    },
                    selection: tab
                ) { tab = $0 }
                .fixedSize()

                if shown.isEmpty {
                    MacWikiCard {
                        Text(WikiCopy.noReview)
                            .font(.orbitListSubtitle)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .frame(maxWidth: .infinity, alignment: .center)
                            .padding(.vertical, 32)
                    }
                } else {
                    VStack(spacing: 14) {
                        ForEach(shown) { card in
                            WikiReviewCard(card: card, entry: card.op.entryId.flatMap(entry),
                                           now: now, busy: busy, actions: actions)
                        }
                    }
                }

                MacWikiCard {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(WikiCopy.autoAccept)
                            .font(.orbitCardTitle)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                        Text(WikiCopy.autoAcceptHint)
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                        autoRow(WikiCopy.reinforce, WikiCopy.reinforceNote)
                        autoRow(WikiCopy.challenge, WikiCopy.challengeNote)
                        (Text(WikiCopy.alwaysAsks).bold() + Text(" · " + WikiCopy.alwaysAsksNote))
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text1)
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(OrbitTokens.Palette.bgSunken,
                                        in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
                    }
                    .padding(18)
                }
            }
            .frame(maxWidth: 1040, alignment: .leading)
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            // The crumb is on the window bar: the title starts the card, 16pt under its top edge.
            .padding(.top, 16)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        // Not into the top safe area: windowed, that is the window bar's band, where the crumb now sits.
        .background(OrbitTokens.Palette.bgBase, ignoresSafeAreaEdges: [])
        .macWindowBarHeadAbove {
            MacWikiBarCrumb(items: [
                .init(WikiCopy.title) { model.nav.pop() },
                .init(WikiCopy.reviewTitle),
            ], columnWidth: 1040)
        }
    }

    private func autoRow(_ title: String, _ note: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "checkmark")
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(OrbitTokens.Palette.successSolid)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.orbitListSubtitle.weight(.semibold)).foregroundStyle(OrbitTokens.Palette.text1)
                Text(note).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2)
            }
        }
    }
}

// MARK: - Wiki Settings & Trash (full-panel centered 640pt card layout)

struct MacWikiSettingsPage: View {
    @Environment(AppModel.self) private var model
    let space: WikiSpace
    var workspaces: WikiSpaceWorkspaces? = nil
    var workspaceLabel: (String) -> String? = { _ in nil }
    var server: WikiSystemModelStatus? = nil
    var trashed = 0
    var health: WikiSpaceHealth? = nil
    var now = Date()
    var busy = false
    var actions = WikiSettingsActions()

    @State private var confirmingFolder = false

    private var mode: WikiReviewMode { WikiModeLogic.mode(of: space.settings) }
    private var repoCard: WikiRepoCard? { health.flatMap { WikiRepoCardLogic.card($0, now: now) } }
    /// Run now, while the card has nothing to set right and so draws no Check again and run now.
    private var runNow: WikiRunNow? { health.flatMap { WikiRepoCardLogic.runNow($0, now: now) } }
    private var maintenance: WikiMaintenanceSettings { space.settings?.maintenance ?? .default }

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(WikiModeCopy.settingsTitle)
                        .font(.orbitPageTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .accessibilityAddTraits(.isHeader)
                    Text([space.slug, space.repoUrlNorm].compactMap { $0 }.joined(separator: " · "))
                        .font(.orbitListSubtitle)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }

                // 1. Review mode
                settingsCard(WikiModeLogic.SettingsSection.reviewMode.title) {
                    VStack(alignment: .leading, spacing: 10) {
                        if let fallback = WikiModeLogic.modeFallback(space.settings) {
                            HStack(alignment: .top, spacing: 8) {
                                Image(systemName: "exclamationmark.triangle.fill")
                                    .foregroundStyle(OrbitTokens.Palette.warningSolid)
                                Text(fallback).font(.orbitNote).fixedSize(horizontal: false, vertical: true)
                            }
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(OrbitTokens.Palette.warningSolid.opacity(0.10),
                                        in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
                        }
                        ForEach(WikiModeLogic.modes, id: \.self) { value in
                            modeOption(value)
                        }
                        (Text(WikiModeCopy.floorsLead).bold() + Text(" " + WikiModeCopy.floorsNote))
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .padding(10)
                            .frame(maxWidth: .infinity, alignment: .leading)
                            .background(OrbitTokens.Palette.bgSunken,
                                        in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
                    }
                }

                // 2. Workspaces
                settingsCard(WikiModeLogic.SettingsSection.workspaces.title) {
                    VStack(alignment: .leading, spacing: 10) {
                        Text(WikiModeCopy.workspacesLead)
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                        if let workspaces {
                            if workspaces.workspaces.isEmpty {
                                Text(WikiModeCopy.workspacesEmpty)
                                    .font(.orbitNote)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                            } else {
                                VStack(spacing: 0) {
                                    ForEach(Array(workspaces.workspaces.enumerated()), id: \.element.id) { index, row in
                                        if index > 0 { Divider().overlay(OrbitTokens.Palette.borderSubtle) }
                                        HStack(spacing: 12) {
                                            VStack(alignment: .leading, spacing: 2) {
                                                Text(row.name)
                                                    .font(.orbitListTitle)
                                                    .foregroundStyle(row.inWiki ? OrbitTokens.Palette.text1 : OrbitTokens.Palette.text3)
                                                if let runner = row.runner {
                                                    Text(runner).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                                                }
                                                if !row.inWiki {
                                                    Text(WikiModeCopy.workspaceLeftOut)
                                                        .font(.orbitLabel)
                                                        .foregroundStyle(OrbitTokens.Palette.text3)
                                                }
                                            }
                                            Spacer(minLength: 8)
                                            Toggle("", isOn: Binding(get: { row.inWiki }, set: { actions.setWorkspace(row.id, $0) }))
                                                .labelsHidden()
                                                .toggleStyle(.switch)
                                        }
                                        .padding(.vertical, 8)
                                    }
                                }
                            }
                            if !workspaces.addable.isEmpty {
                                Menu {
                                    Section(WikiModeCopy.addWorkspaceGroup) {
                                        ForEach(workspaces.addable) { row in
                                            Button { actions.setWorkspace(row.id, true) } label: {
                                                Text(row.name)
                                                if let runner = row.runner { Text(runner) }
                                            }
                                        }
                                    }
                                } label: {
                                    Label(WikiModeCopy.addWorkspace, systemImage: "plus")
                                        .font(.orbitListSubtitle)
                                        .foregroundStyle(OrbitTokens.Palette.brand)
                                }
                                .menuStyle(.button)
                                .buttonStyle(.plain)
                                .menuIndicator(.hidden)
                            }
                        }
                        Text(space.repoUrlNorm == nil ? WikiModeCopy.workspacesJoinNoRepository : WikiModeCopy.workspacesJoin)
                            .font(.orbitLabel)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                    }
                }

                // 3. Maintenance
                settingsCard(WikiModeLogic.SettingsSection.maintenance.title) {
                    VStack(alignment: .leading, spacing: 12) {
                        if maintenance.enabled {
                            if let card = repoCard {
                                repoStatusBlock(card)
                            }
                            kvLine(WikiModeCopy.status) {
                                HStack(spacing: 5) {
                                    Circle().fill(OrbitTokens.Palette.successSolid).frame(width: 7, height: 7)
                                    Text(WikiModeCopy.on).font(.orbitListSubtitle)
                                }
                            }
                            let place = maintenance.workspaceId.flatMap(workspaceLabel) ?? maintenance.workspaceId ?? "—"
                            kvLine(WikiModeCopy.repoFrom) { Text(place).font(.orbitListSubtitle) }
                            if let server {
                                kvLine(WikiModeCopy.model) { WikiModelValue(model: server) }
                            }
                            kvLine(WikiModeCopy.dailyLimit) { Text(WikiModeCopy.runsADay(maintenance.dailyRunLimit)).font(.orbitListSubtitle) }
                            kvLine(WikiModeCopy.lookback) { Text(WikiModeCopy.lookbackLabel(maintenance.lookbackDays)).font(.orbitListSubtitle) }
                            Divider().overlay(OrbitTokens.Palette.borderSubtle)
                            HStack(spacing: 8) {
                                Button(WikiModeCopy.maintenanceEdit + "…", action: actions.setUp)
                                    .buttonStyle(MacWebButtonStyle(kind: .bordered))
                                if let runNow {
                                    Button(WikiRepoCardCopy.runNow) { actions.runNow(false) }
                                        .buttonStyle(MacWebButtonStyle(kind: .bordered))
                                        .disabled(!runNow.canRun)
                                }
                                Button(WikiModeCopy.turnOff, action: actions.turnOff)
                                    .buttonStyle(MacWebButtonStyle(kind: .danger))
                                Spacer(minLength: 0)
                            }
                            if let blocked = runNow?.blocked {
                                Text(blocked).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
                            }
                            if server != nil {
                                Text(WikiModeCopy.privacyNote)
                                    .font(.orbitLabel)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                            }
                        } else {
                            HStack(alignment: .center, spacing: 12) {
                                VStack(alignment: .leading, spacing: 3) {
                                    Text(WikiModeCopy.maintenanceName)
                                        .font(.orbitListTitle.weight(.semibold))
                                        .foregroundStyle(OrbitTokens.Palette.text1)
                                    Text(WikiModeCopy.maintenanceNoteServer)
                                        .font(.orbitNote)
                                        .foregroundStyle(OrbitTokens.Palette.text2)
                                        .fixedSize(horizontal: false, vertical: true)
                                }
                                Spacer(minLength: 8)
                                Text(WikiModeCopy.off)
                                    .font(.orbitLabel)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                Button(WikiModeCopy.setUp, action: actions.setUp)
                                    .buttonStyle(MacWebButtonStyle(kind: .bordered))
                            }
                            if server != nil {
                                Text(WikiModeCopy.privacyNote)
                                    .font(.orbitLabel)
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                            }
                        }
                    }
                }

                // 4. Danger Zone (Move to Trash)
                settingsCard(WikiModeLogic.SettingsSection.trash.title, titleColor: OrbitTokens.Palette.error) {
                    VStack(alignment: .leading, spacing: 10) {
                        HStack(alignment: .center, spacing: 12) {
                            VStack(alignment: .leading, spacing: 3) {
                                Text(WikiModeCopy.trashTitle)
                                    .font(.orbitListTitle.weight(.semibold))
                                    .foregroundStyle(OrbitTokens.Palette.text1)
                                Text(WikiModeCopy.trashNote)
                                    .font(.orbitNote)
                                    .foregroundStyle(OrbitTokens.Palette.text2)
                                    .fixedSize(horizontal: false, vertical: true)
                            }
                            Spacer(minLength: 8)
                            Button(WikiModeCopy.trashOpen, action: actions.moveToTrash)
                                .buttonStyle(MacWebButtonStyle(kind: .danger))
                        }
                        if trashed > 0 {
                            Divider().overlay(OrbitTokens.Palette.borderSubtle)
                            Button(action: actions.openTrash) {
                                HStack(spacing: 6) {
                                    Text(WikiModeCopy.trashPageTitle)
                                        .font(.orbitListSubtitle)
                                        .foregroundStyle(OrbitTokens.Palette.brand)
                                    Text("· \(WikiModeCopy.trashRowCount(trashed))")
                                        .font(.orbitLabel)
                                        .foregroundStyle(OrbitTokens.Palette.text3)
                                    Spacer(minLength: 0)
                                    Image(systemName: "chevron.right")
                                        .font(.orbitChevron)
                                        .foregroundStyle(OrbitTokens.Palette.text4)
                                }
                                .contentShape(Rectangle())
                            }
                            .buttonStyle(.plain)
                        }
                    }
                }
            }
            .frame(maxWidth: 640, alignment: .leading)
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            // The crumb is on the window bar: the title starts the card, 16pt under its top edge.
            .padding(.top, 16)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        // Not into the top safe area: windowed, that is the window bar's band, where the crumb now sits.
        .background(OrbitTokens.Palette.bgBase, ignoresSafeAreaEdges: [])
        .macWindowBarHeadAbove {
            MacWikiBarCrumb(items: [
                .init(WikiCopy.title) { model.nav.pop() },
                .init(WikiModeCopy.settings),
            ], columnWidth: 640)
        }
        .disabled(busy)
    }

    private func settingsCard<C: View>(_ title: String, titleColor: Color = OrbitTokens.Palette.text1,
                                       @ViewBuilder content: () -> C) -> some View {
        MacWikiCard {
            VStack(alignment: .leading, spacing: 0) {
                Text(title)
                    .font(.orbitCardTitle)
                    .foregroundStyle(titleColor)
                    .padding(.horizontal, 18)
                    .padding(.vertical, 12)
                Divider().overlay(OrbitTokens.Palette.borderSubtle)
                content()
                    .padding(18)
            }
        }
    }

    private func modeOption(_ value: WikiReviewMode) -> some View {
        let on = value == mode
        return VStack(alignment: .leading, spacing: 8) {
            Button {
                if !on { actions.setMode(value) }
            } label: {
                HStack(alignment: .top, spacing: 10) {
                    Image(systemName: on ? "largecircle.fill.circle" : "circle")
                        .font(.orbitGlyph)
                        .foregroundStyle(on ? OrbitTokens.Palette.brand : OrbitTokens.Palette.text3)
                        .padding(.top, 1)
                    VStack(alignment: .leading, spacing: 3) {
                        HStack(spacing: 6) {
                            Text(WikiModeCopy.modeLabel(value))
                                .font(.orbitListTitle.weight(.semibold))
                                .foregroundStyle(OrbitTokens.Palette.text1)
                            if value == WikiModeLogic.defaultMode {
                                Text(WikiModeCopy.modeDefault)
                                    .font(.orbitBadge.weight(.medium))
                                    .foregroundStyle(OrbitTokens.Palette.text3)
                                    .padding(.horizontal, 6)
                                    .padding(.vertical, 1)
                                    .background(OrbitTokens.Palette.fillMuted, in: Capsule())
                            }
                        }
                        Text(WikiModeCopy.modeNote(value))
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                    Spacer(minLength: 0)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)

            if value == .automatic {
                HStack(alignment: .center, spacing: 10) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(WikiModeCopy.spotCheck)
                            .font(.orbitListSubtitle.weight(.medium))
                            .foregroundStyle(OrbitTokens.Palette.text1)
                        Text(WikiModeCopy.spotCheckNote)
                            .font(.orbitLabel)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                    }
                    Spacer(minLength: 8)
                    Toggle("", isOn: Binding(get: { space.settings?.automaticSpotChecks == true },
                                             set: { actions.setSpotChecks($0) }))
                        .labelsHidden()
                        .toggleStyle(.switch)
                        .disabled(mode != .automatic)
                }
                .padding(.leading, 26)
                .opacity(mode == .automatic ? 1 : 0.5)
            }
        }
        .padding(12)
        .background(on ? OrbitTokens.Palette.brandTint.opacity(0.45) : OrbitTokens.Palette.bgBase,
                    in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous)
            .strokeBorder(on ? OrbitTokens.Palette.brandBorder : OrbitTokens.Palette.borderSubtle, lineWidth: 1))
    }

    private func repoStatusBlock(_ card: WikiRepoCard) -> some View {
        let tint: Color = switch card.tone {
        case .muted: OrbitTokens.Palette.text2
        case .warn:  OrbitTokens.Palette.warningSolid
        case .error: OrbitTokens.Palette.errorSolid
        }
        return VStack(alignment: .leading, spacing: 8) {
            Text(card.tag).font(.orbitLabel.weight(.semibold)).foregroundStyle(tint)
            Text(card.line).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text2).fixedSize(horizontal: false, vertical: true)
            HStack(spacing: 8) {
                Button(WikiRepoCardCopy.checkAndRun) { actions.runNow(false) }
                    .buttonStyle(MacWebButtonStyle(kind: .bordered, small: true))
                    .disabled(!card.canRun)
                Button(WikiRepoCardCopy.changeWorkspace, action: actions.setUp)
                    .buttonStyle(MacWebButtonStyle(kind: .bordered, small: true))
                if card.useFolder {
                    Button(WikiRepoCardCopy.useFolder) { confirmingFolder = true }
                        .buttonStyle(MacWebButtonStyle(kind: .bordered, small: true))
                        .disabled(!card.canRun)
                        .orbitConfirmation(WikiRepoCardCopy.useFolderTitle, isPresented: $confirmingFolder) {
                            Button(WikiRepoCardCopy.useFolder) { actions.runNow(true) }
                            Button(WikiModeCopy.cancel, role: .cancel) {}
                        } message: {
                            Text(WikiRepoCardCopy.useFolderNote)
                        }
                }
            }
            if let blocked = card.blocked {
                Text(blocked).font(.orbitLabel).foregroundStyle(OrbitTokens.Palette.text3)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(OrbitTokens.Palette.bgSunken, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.field, style: .continuous))
    }

    private func kvLine<V: View>(_ label: String, @ViewBuilder value: () -> V) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(label).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3)
            Spacer(minLength: 8)
            value().foregroundStyle(OrbitTokens.Palette.text1)
        }
    }
}

struct MacWikiTrashPage: View {
    @Environment(AppModel.self) private var model
    let rows: [WikiTrashRow]
    var busy = false
    var actions = WikiTrashActions()

    @State private var purging: WikiTrashRow?

    var body: some View {
        ScrollView {
            VStack(alignment: .leading, spacing: 16) {
                VStack(alignment: .leading, spacing: 4) {
                    Text(WikiModeCopy.trashPageTitle)
                        .font(.orbitPageTitle)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                    Text(WikiModeCopy.trashPageLead)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
                MacWikiCard {
                    if rows.isEmpty {
                        Text(WikiModeCopy.trashPageEmpty)
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .padding(20)
                    } else {
                        VStack(spacing: 0) {
                            ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                                if index > 0 { Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18) }
                                HStack(alignment: .center, spacing: 12) {
                                    VStack(alignment: .leading, spacing: 3) {
                                        Text(row.title)
                                            .font(.orbitListTitle.weight(.semibold))
                                            .foregroundStyle(OrbitTokens.Palette.text1)
                                        Text(WikiModeCopy.trashRowLine(deletedAt: row.deletedAt, purgeAt: row.purgeAt, entries: row.entries))
                                            .font(.orbitLabel)
                                            .foregroundStyle(OrbitTokens.Palette.text3)
                                    }
                                    Spacer(minLength: 8)
                                    Button(WikiModeCopy.trashRestore) { actions.restore(row) }
                                        .buttonStyle(MacWebButtonStyle(kind: .bordered, small: true))
                                    Button(WikiModeCopy.trashDeletePermanently) { purging = row }
                                        .buttonStyle(MacWebButtonStyle(kind: .danger, small: true))
                                }
                                .padding(.horizontal, 18)
                                .padding(.vertical, 12)
                                .orbitConfirmation(WikiModeCopy.trashPurgeQuestion,
                                                   isPresented: Binding(get: { purging?.id == row.id }, set: { if !$0 { purging = nil } })) {
                                    Button(WikiModeCopy.trashPurgeConfirm, role: .destructive) { actions.purge(row) }
                                    Button(WikiModeCopy.cancel, role: .cancel) {}
                                } message: {
                                    Text(WikiModeCopy.trashPurgeBody(entries: row.entries))
                                }
                            }
                        }
                    }
                }
            }
            .frame(maxWidth: 640, alignment: .leading)
            .padding(.horizontal, OrbitTokens.Space.pageSide)
            // The crumb is on the window bar: the title starts the card, 16pt under its top edge.
            .padding(.top, 16)
            .padding(.bottom, 24)
            .frame(maxWidth: .infinity)
        }
        // Not into the top safe area: windowed, that is the window bar's band, where the crumb now sits.
        .background(OrbitTokens.Palette.bgBase, ignoresSafeAreaEdges: [])
        .macWindowBarHeadAbove {
            MacWikiBarCrumb(items: [
                .init(WikiCopy.title) { model.nav.popToRoot() },
                .init(WikiModeCopy.settings) { model.nav.pop() },
                .init(WikiModeCopy.trashPageTitle),
            ], columnWidth: 640)
        }
        .disabled(busy)
    }
}
#endif
