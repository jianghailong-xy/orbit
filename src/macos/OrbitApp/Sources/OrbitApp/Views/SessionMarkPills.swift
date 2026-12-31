import SwiftUI
import OrbitKit

/// A session's marks (`SessionDisplay.marks`), drawn after its state word: one small labelled capsule
/// per fact, in the mark's own tone. `more` is a phone row's "+N" for the marks it leaves out.
struct SessionMarkPills: View {
    let marks: [SessionMark]
    var more: String? = nil

    var body: some View {
        HStack(spacing: 4) {
            ForEach(marks, id: \.self) { SessionMarkPill(mark: $0) }
            if let more {
                Text(more).font(.orbitMeta).foregroundStyle(.secondary)
            }
        }
        .fixedSize()
    }
}

struct SessionMarkPill: View {
    let mark: SessionMark

    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: mark.symbol).imageScale(.small).fontWeight(.semibold)
            Text(mark.word).lineLimit(1)
        }
        .font(.orbitMeta)
        .padding(.horizontal, 5)
        .padding(.vertical, 1)
        .foregroundStyle(color)
        .background(color.opacity(0.1), in: Capsule())
        .overlay(Capsule().strokeBorder(color.opacity(0.35), lineWidth: 0.5))
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(mark.word)
    }

    private var color: Color {
        switch mark.tone {
        case .warning: return .orange
        case .error:   return .red
        case .success: return .green
        case .brand:   return .blue
        case .neutral: return .secondary
        }
    }
}

/// Neutral `Draft` pill with pencil glyph for a session row whose Composer holds unsent text or
/// staged attachments (Option B + P1: keeps red = Failed, amber = Needs you, blue = Running).
struct SessionDraftPillView: View {
    var body: some View {
        HStack(spacing: 3) {
            Image(systemName: "pencil").imageScale(.small).fontWeight(.semibold)
            Text("Draft").lineLimit(1)
        }
        .font(.orbitMeta.weight(.semibold))
        .padding(.horizontal, 5)
        .padding(.vertical, 1)
        .foregroundStyle(Color.secondary)
        .background(Color.secondary.opacity(0.12), in: RoundedRectangle(cornerRadius: 4, style: .continuous))
        .overlay(
            RoundedRectangle(cornerRadius: 4, style: .continuous)
                .strokeBorder(Color.secondary.opacity(0.24), lineWidth: 0.5)
        )
        .fixedSize()
        .accessibilityHidden(true)
    }
}

/// A list row's title-line icons (`SessionDisplay.rowIcons`): glyphs at the end of the first line,
/// red for Failed and grey otherwise, each with its tip as tooltip and VoiceOver label.
struct SessionRowIconsView: View {
    let icons: [SessionRowIcon]

    var body: some View {
        ForEach(icons, id: \.self) { icon in
            Image(systemName: icon.symbol)
                .font(.orbitMeta)
                .foregroundStyle(icon.tone == .error ? Color.red : Color.secondary)
                .orbitTooltip(icon.tip, delay: OrbitTooltipDefaults.textDelay)
                .accessibilityLabel(icon.tip)
        }
    }
}

/// Who else can open this session, beside the row's time as on the web's `SessionTitleRow`: a globe while
/// a public link opens it, two people while people the owner invited can reply.
struct SessionAccessIconsView: View {
    let session: Session

    static let sharedTip = "Shared · anyone with the link"
    static let guestsTip = "People you invited can reply"

    var body: some View {
        // In a team: only its own people see it, or somebody else is in charge of what everybody sees.
        if session.standing?.visibility == .onlyMe { icon("lock.fill", "Only you") }
        else if AccountReader.isAnother(session.standing) { TeamRowMark(standing: session.standing, size: 16) }
        if session.shared == true { icon("globe", Self.sharedTip) }
        if session.hasGuests == true { icon("person.2", Self.guestsTip) }
    }

    private func icon(_ symbol: String, _ tip: String) -> some View {
        Image(systemName: symbol)
            .font(.orbitMeta)
            .foregroundStyle(Color.secondary)
            .orbitTooltip(tip, delay: OrbitTooltipDefaults.textDelay)
            .accessibilityLabel(tip)
    }
}
