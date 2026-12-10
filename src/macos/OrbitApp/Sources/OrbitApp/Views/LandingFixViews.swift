import SwiftUI
import OrbitKit

// A failed landing fixed by the task's own session (contract revision 42, §12.5, §12.7), as the owner
// ruled it on docs/mocks/landing-fix-own-session (iPhone 02 b–d, web 06 d–e). Every word and every
// reading is `LandingFix`'s in OrbitKit; these views only lay them out.

/// ② b ①: the landing-fix turn as the card it is, in the task's own session — not the reader's bubble,
/// since nobody typed it.
struct LandingFixCardView: View {
    let card: LandingFixCard
    var ts: String?
    var attachments: [TurnAttachment] = []
    var undelivered: Bool = false
    var onCancelQueued: (() -> Void)?

    private var evidenceThumbnails: [LandingEvidenceThumbnailGrid.Item] {
        var items: [LandingEvidenceThumbnailGrid.Item] = card.evidenceFiles.map { ev in
            LandingEvidenceThumbnailGrid.Item(
                fileId: ev.fileId,
                title: ev.fileName,
                subtitle: ev.label ?? ev.stepName,
                isFailure: true)
        }
        let known = Set(items.map(\.fileId))
        for att in attachments where att.isImage && !known.contains(att.id) {
            items.append(LandingEvidenceThumbnailGrid.Item(
                fileId: att.id,
                title: att.name ?? "Screenshot",
                subtitle: "Annotated failing element attached to fix turn",
                isFailure: true))
        }
        return items
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 9) {
            HStack(spacing: 6) {
                Image(systemName: "exclamationmark.triangle.fill").font(.orbitMeta)
                Text(LandingFixCopy.provenance).font(.orbitMeta.weight(.bold)).lineLimit(1)
                Spacer(minLength: 6)
                Text(card.badge)
                    .font(.orbitMeta.weight(.semibold))
                    .padding(.horizontal, 8).padding(.vertical, 2)
                    .background(Color.orange.opacity(0.14), in: Capsule())
                    .overlay(Capsule().strokeBorder(Color.orange.opacity(0.35), lineWidth: 1))
            }
            .foregroundStyle(Color.orange)
            Text(card.heading)
                .font(.orbitProse.weight(.bold))
                .fixedSize(horizontal: false, vertical: true)
            lead
            if !card.agentFindings.isEmpty {
                VStack(alignment: .leading, spacing: 4) {
                    ForEach(card.agentFindings, id: \.self) { finding in
                        HStack(alignment: .firstTextBaseline, spacing: 6) {
                            Text(InlineLandingCopy.badgeAgent)
                                .font(.system(size: 9, weight: .bold))
                                .foregroundStyle(.purple)
                                .padding(.horizontal, 5).padding(.vertical, 1)
                                .background(Color.purple.opacity(0.14), in: RoundedRectangle(cornerRadius: 4))
                            Text(finding)
                                .font(.orbitSubtext)
                                .foregroundStyle(.red)
                                .fixedSize(horizontal: false, vertical: true)
                        }
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.red.opacity(0.06), in: RoundedRectangle(cornerRadius: 8))
                .accessibilityIdentifier("landing-fix-agent-findings")
            }
            if !evidenceThumbnails.isEmpty {
                LandingEvidenceThumbnailGrid(items: evidenceThumbnails)
                    .accessibilityIdentifier("landing-fix-evidence-screenshots")
            }
            if !card.boxLines.isEmpty {
                VStack(alignment: .leading, spacing: 3) {
                    ForEach(Array(card.boxLines.enumerated()), id: \.offset) { _, line in
                        Text(line).font(.orbitMono).lineLimit(2).truncationMode(.middle)
                    }
                }
                .padding(.horizontal, 10).padding(.vertical, 8)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.primary.opacity(0.04), in: RoundedRectangle(cornerRadius: 8))
                .accessibilityIdentifier("landing-fix-files")
            }
            VStack(alignment: .leading, spacing: 4) {
                ForEach(Array(card.steps.enumerated()), id: \.offset) { index, step in
                    HStack(alignment: .firstTextBaseline, spacing: 6) {
                        Text("\(index + 1).").monospacedDigit()
                        Text(step).fixedSize(horizontal: false, vertical: true)
                    }
                }
            }
            .font(.orbitSubtext)
            Divider()
            footer
            if undelivered {
                Text(SessionMessageCard.undelivered).font(.orbitMeta).foregroundStyle(.orange)
            }
            if let onCancelQueued {
                Button(role: .destructive, action: onCancelQueued) { Text("Cancel") }
                    .font(.orbitMeta).buttonStyle(.plain).foregroundStyle(.secondary)
            }
        }
        .padding(12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.orange.opacity(0.07), in: RoundedRectangle(cornerRadius: 12))
        .overlay(
            RoundedRectangle(cornerRadius: 12).strokeBorder(
                Color.orange.opacity(0.28),
                style: StrokeStyle(lineWidth: 1, dash: onCancelQueued != nil ? [4, 3] : []))
        )
        .orbitCardWidth()
        .accessibilityElement(children: .contain)
        .accessibilityIdentifier("landing-fix-card")
    }

    /// `Conflict while rebasing onto the project branch at 41ac9e0. Nothing was pushed.` — the commit as
    /// code, the last sentence in bold.
    private var lead: some View {
        var text = AttributedString(card.lead)
        if let sha = card.sha {
            var code = AttributedString(" \(sha)")
            code.font = .orbitMono
            text += code
            text += AttributedString(".")
        }
        var pushed = AttributedString(" \(LandingFixCopy.nothingWasPushed)")
        pushed.font = .orbitSubtext.weight(.semibold)
        text += pushed
        return Text(text).font(.orbitSubtext).fixedSize(horizontal: false, vertical: true)
    }

    @ViewBuilder private var footer: some View {
        Text(card.footer).font(.orbitMeta).foregroundStyle(.secondary)
            .fixedSize(horizontal: false, vertical: true)
    }
}

/// ② b ③: the one line the session gains once the fix it committed is queued to land again —
/// `Landing 4be19c2 again`. Read off the session's own landing (`sourceLanding`): its
/// record's `FIXED_BY_SESSION` that this session asked for, which names the commit.
struct LandingFixAgainLine: View {
    let console: ConsoleModel
    @Environment(AppModel.self) private var app
    @State private var landing: SessionLandingView?

    var body: some View {
        if let source = console.worktree.detail?.sourceLanding, !source.landingSessionId.isEmpty {
            let asked = (landingID: source.landingSessionId, state: source.state)
            // A stack, not a Group: until the line exists there is nothing else to hang the read on, and an
            // empty Group is no view, so its `.task` would never run.
            VStack(spacing: 0) {
                Color.clear.frame(height: 0)
                if let line = LandingFix.againLine(landing, by: console.sessionID) {
                    HStack(spacing: 6) {
                        Image(systemName: "arrow.triangle.2.circlepath").foregroundStyle(Color.accentColor)
                        Text(line).foregroundStyle(.secondary)
                    }
                    .font(.orbitLabel)
                    .padding(.horizontal, 12).padding(.vertical, 6)
                    .background(Color.primary.opacity(0.05), in: Capsule())
                    .frame(maxWidth: .infinity)
                    .padding(.bottom, .composerBandGap)
                    .accessibilityElement(children: .combine)
                    .accessibilityIdentifier("landing-fix-again")
                }
            }
            // Read again whenever the session's own landing moves.
            .task(id: "\(asked.landingID)|\(asked.state)") {
                await read(asked.landingID)
            }
        }
    }

    private func read(_ id: String) async {
        guard let baseURL = app.baseURL else { return }
        let api = APIClient(baseURL: baseURL, tokenStore: app.tokenStore)
        if let detail = try? await api.sessionDetail(id) { landing = detail.landing }
    }
}

/// Web board 06 d: one Open items row under "Being fixed by its session" — the failure, who has it,
/// and the way into that session.
struct BeingFixedItemRow: View {
    let row: ProjectOpenItemRow
    let taskTitle: String?
    let now: Date

    @Environment(\.openURL) private var openURL

    var body: some View {
        Button {
            PlatformHaptics.tap()
            if let id = row.workSession?.sessionId, let url = URL(string: "orbit-session:\(PublicID.toPublic(id))") {
                openURL(url)
            }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 10) {
                Image(systemName: "person").font(.orbitMeta).foregroundStyle(Color.purple)
                VStack(alignment: .leading, spacing: 2) {
                    Text(LandingFix.itemHead(row, taskTitle: taskTitle))
                        .font(.orbitSubtext).foregroundStyle(.primary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text(LandingFix.itemDetail(row, now: now))
                        .font(.orbitLabel).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                    Text("\(LandingFixCopy.openSessionLink) ›")
                        .font(.orbitLabel.weight(.semibold)).foregroundStyle(Color.purple)
                }
                Spacer(minLength: 0)
            }
            .padding(.vertical, 2)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityIdentifier("being-fixed:\(row.itemId)")
    }
}
