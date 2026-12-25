import SwiftUI
import OrbitKit

/// The messages the reader sent that nothing has read yet, one row each (docs/mocks/steer-tray,
/// decided 2026-10-16; web parity: `PendingTray.tsx`), as the composer band's first card: right under
/// the conversation, above the parking strip (docs/mocks/pending-tray-above-parking, decided
/// 2026-10-28). They are not part of the conversation until the engine reads them
/// (`TranscriptState.unreadSteers`), so what is still open about each — where it is going, how far it
/// got, the way to take it back — is said here, over the composer the next one is being typed in.
///
/// A row is headed into the turn running now (a steer: ↳) or queued for the next one. A queued row on
/// an engine that takes a message mid-turn offers Steer, which sends it into the current turn.
/// Withdraw takes a row back and its words return to the composer under any draft. What a row cannot
/// do — a Codex steer cannot be given back once Codex has it — it does not offer.
struct PendingTrayView: View {
    let console: ConsoleModel
    let rows: [PendingTrayRow]
    /// Under the rows, why none of them can go into the turn running now — an engine that takes no
    /// message mid-turn (Cursor CLI's would stop the turn), said only while one is waiting for the
    /// next turn (board iOS 5 ⑤, web `PendingTray`'s `note`).
    var note: String? = nil
    /// The session, when its runner's update or a full runner, run or batch holds what waits for the
    /// next turn: each such row says so in place of `Queued for next turn` (boards
    /// queued-card-runner-updating ⑤, queued-card-runner-full ②; web `usePendingTray`).
    var held: Session? = nil
    @Environment(\.l10n) private var l10n

    var body: some View {
        if !rows.isEmpty {
            VStack(spacing: 0) {
                ForEach(Array(rows.enumerated()), id: \.element.id) { index, row in
                    if index > 0 { Divider().padding(.leading, 38) }
                    PendingTrayRowView(row: row,
                                       held: heldFoot(row),
                                       onSteer: { Task { await console.steerQueued(row.bubble) } },
                                       onWithdraw: { withdraw(row) })
                }
                if let note, rows.contains(where: { $0.heading == .nextTurn }) {
                    Divider().padding(.leading, 38)
                    Text(note)
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.leading, 38)
                        .padding(.trailing, 12)
                        .padding(.vertical, 8)
                }
            }
            .composerBandCard(cornerRadius: 12)
            .accessibilityElement(children: .contain)
            .accessibilityLabel(l10n.t(OrbitL10n.Sessions.trayLabel))
            .padding(.bottom, .composerBandGap)
        }
    }

    /// The tag a row waiting for the next turn reads while `held` holds it.
    private func heldFoot(_ row: PendingTrayRow) -> RunnerUpdatingFoot? {
        guard let held, row.heading == .nextTurn, !row.busy else { return nil }
        return RunnerUpdatingFoot(bubbleID: row.bubble.id, session: held, machine: console.runnerName,
                                  runnerID: console.runnerID, runnerActive: console.runnerActiveSessions,
                                  runnerLimit: console.runnerMaxConcurrent)
    }

    /// A steer — on its way into the turn, whoever holds it — is taken back by its own door; a message
    /// queued for the next turn by the queue's Cancel. Both hand the words back under the draft.
    private func withdraw(_ row: PendingTrayRow) {
        if row.bubble.steer {
            Task { await console.withdrawSteer(row.bubble) }
        } else {
            Task { await console.cancelQueued(row.bubble) }
        }
    }
}

private struct PendingTrayRowView: View {
    let row: PendingTrayRow
    var held: RunnerUpdatingFoot? = nil
    let onSteer: () -> Void
    let onWithdraw: () -> Void
    @Environment(\.l10n) private var l10n
    /// One line, so a long message does not push the composer up the screen; pressed, the words open
    /// in place.
    @State private var open = false

    private var intoTurn: Bool { row.heading == .currentTurn }

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: intoTurn ? "arrow.turn.down.right" : "text.line.last.and.arrowtriangle.forward")
                .font(.orbitLabel)
                .foregroundStyle(intoTurn ? Color.accentColor : Color.secondary)
                .frame(width: 16)
                .accessibilityLabel(l10n.t(intoTurn ? OrbitL10n.Sessions.trayIntoTurn : OrbitL10n.Sessions.trayNextTurn))
            if let image = row.bubble.attachments.first(where: \.isImage) {
                TrayThumb(attachment: image)
            }
            VStack(alignment: .leading, spacing: 1) {
                Text(row.words(l10n))
                    .font(row.bubble.shell ? .orbitMono : .orbitControl)
                    .foregroundStyle(row.bubble.text.isEmpty ? Color.secondary : Color.primary)
                    .lineLimit(open ? nil : 1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .contentShape(Rectangle())
                    .onTapGesture { open.toggle() }
                if let held {
                    RunnerUpdatingTagView(foot: held)
                } else {
                    Text(row.standingWords(l10n))
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                }
            }
            .opacity(row.busy ? 0.5 : 1)
            if !row.busy {
                if row.offersSteer {
                    Button(action: onSteer) {
                        Label(l10n.t(OrbitL10n.Sessions.traySteer), systemImage: "arrow.turn.down.right")
                            .font(.orbitLabel)
                    }
                    .buttonStyle(.borderless)
                    .help(l10n.t(OrbitL10n.Sessions.traySteerHint))
                }
                if row.offersWithdraw {
                    Button(action: onWithdraw) {
                        Image(systemName: "trash")
                            .font(.orbitLabel)
                            .frame(width: 28, height: 28)
                            .contentShape(Rectangle())
                    }
                    .buttonStyle(.borderless)
                    .foregroundStyle(.secondary)
                    .help(l10n.t(OrbitL10n.Sessions.trayWithdrawHint))
                    .accessibilityLabel(l10n.t(OrbitL10n.Sessions.trayWithdraw))
                }
            }
        }
        .padding(.leading, 12)
        .padding(.trailing, 6)
        .padding(.vertical, 6)
    }
}

/// A row's picture, at the size of a line of text.
private struct TrayThumb: View {
    let attachment: TurnAttachment
    @Environment(AttachmentImageStore.self) private var store

    var body: some View {
        let shape = RoundedRectangle(cornerRadius: 6)
        Group {
            if let image = store.image(for: attachment.id) {
                Image(platformImage: image).resizable().scaledToFill()
            } else {
                Color.clear
            }
        }
        .frame(width: 26, height: 26)
        .background(.quaternary, in: shape)
        .clipShape(shape)
        .overlay { shape.strokeBorder(.primary.opacity(0.08)) }
        .loadsAttachmentImage(attachment.id, from: store)
    }
}
