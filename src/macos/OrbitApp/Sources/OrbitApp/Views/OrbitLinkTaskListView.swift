import SwiftUI
import OrbitKit

// Two or more task cards in a row, drawn as one list (docs/mocks/task-link-card/board.png, B — the
// browser's `OrbitLinkGroup`): a header with the project when every row shares it and the count, then
// one row per task — its state's glyph, the title, the facts under it, its state's word and the time
// on the right. Every word is OrbitKit's (`OrbitLinkTaskRow`, `OrbitLinkTaskList`).

struct OrbitLinkTaskListView: View {
    let refs: [OrbitLinkRef]
    var inBubble: Bool = false

    @Environment(AppModel.self) private var app: AppModel?
    @Environment(\.opensPagesOverConsole) private var overConsole
    @Environment(\.opensTasksOverPage) private var overPage

    private var cards: OrbitLinkCards? { app?.linkCards }

    var body: some View {
        let contents = refs.map { cards?.content(for: $0) ?? .loading($0, host: "") }
        let list = OrbitLinkTaskList.make(contents)
        VStack(alignment: .leading, spacing: 0) {
            head(list)
            ForEach(refs.indices, id: \.self) { index in
                if index > 0 { Divider().opacity(0.6) }
                OrbitLinkTaskListRow(ref: refs[index], content: contents[index],
                                     sharedProject: list.sharedProject != nil, open: { open(refs[index]) })
            }
        }
        .frame(maxWidth: .infinity, alignment: .leading)
        .clipShape(RoundedRectangle(cornerRadius: inBubble ? 8 : 12))
        .modifier(OrbitLinkCardFrame(inBubble: inBubble, radius: inBubble ? 8 : 12))
    }

    private func head(_ list: OrbitLinkTaskList) -> some View {
        HStack(spacing: 6) {
            if let project = list.sharedProject {
                Image(systemName: "square.stack.3d.up").font(.orbitMeta).foregroundStyle(.secondary)
                Text(project).font(.orbitLabel).foregroundStyle(.secondary)
                    .lineLimit(1).truncationMode(.tail)
            }
            Spacer(minLength: 6)
            Text(list.count).font(.orbitLabel).foregroundStyle(.tertiary).fixedSize()
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 7)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.03))
        .overlay(alignment: .bottom) { VStack(spacing: 0) { Divider() } }
    }

    /// A row goes where its task lives, as a card would (`OrbitLinkDestination.tap`).
    private func open(_ ref: OrbitLinkRef) {
        guard let app, let cards else { return }
        app.open(cards.destination(for: ref), overConsole: overConsole, overPage: overPage)
    }
}

/// One row of the list: the task, opened by a tap on the row, and its Run press beside its state when the
/// server would start it. The row opens on a tap of its own rather than being a button, so the Run inside
/// it gets its own press (a button inside another button's label does not reliably).
struct OrbitLinkTaskListRow: View {
    let ref: OrbitLinkRef
    let content: OrbitLinkCardContent
    let sharedProject: Bool
    var showChevron: Bool = false
    let open: () -> Void

    /// Why the last Run press did not start the task, until the next press.
    @State private var runFailure: String?

    var body: some View {
        rowBody
            .onTapGesture { open() }
            .accessibilityAddTraits(.isButton)
    }

    @ViewBuilder
    private var rowBody: some View {
        HStack(alignment: .center, spacing: 10) {
            if let task = content.taskRow {
                TaskStateGlyph(pill: task.pill).frame(width: 18)
                VStack(alignment: .leading, spacing: 2) {
                    Text(task.title).font(.orbitProse.weight(.medium))
                        .lineLimit(1).truncationMode(.tail)
                    Text(task.rowLine(sharedProject: sharedProject)).font(.orbitLabel).foregroundStyle(.secondary)
                        .lineLimit(1).truncationMode(.tail)
                    if let runFailure {
                        Text(runFailure).font(.orbitLabel).foregroundStyle(.red)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                Spacer(minLength: 6)
                if task.startable { OrbitLinkRunPress(ref: ref, row: task, failure: $runFailure) }
                VStack(alignment: .trailing, spacing: 2) {
                    Text(task.pill.label).font(.orbitLabel.weight(.medium))
                        .foregroundStyle(TaskStateGlyph.color(task.pill.kind))
                    if let time = task.time {
                        Text(time).font(.orbitLabel).foregroundStyle(.secondary)
                    }
                }
                .lineLimit(1).fixedSize()
                if showChevron {
                    Image(systemName: "chevron.right")
                        .font(.orbitMeta.weight(.semibold))
                        .foregroundStyle(.tertiary)
                }
            } else {
                Image(systemName: "checkmark.square").font(.orbitLabel).foregroundStyle(.tertiary).frame(width: 18)
                if content.state == .loading {
                    RoundedRectangle(cornerRadius: 4).fill(Color.primary.opacity(0.07))
                        .frame(height: 12).frame(maxWidth: 260)
                    Spacer(minLength: 0)
                } else {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(content.title ?? OrbitLinkCopy.notAvailable).font(.orbitProse.weight(.medium))
                            .foregroundStyle(.secondary)
                        Text(OrbitLinkCopy.unavailableReason).font(.orbitLabel).foregroundStyle(.secondary)
                    }
                    Spacer(minLength: 0)
                }
            }
        }
        .padding(.vertical, 9)
        .padding(.leading, 10)
        .padding(.trailing, 12)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }

}
