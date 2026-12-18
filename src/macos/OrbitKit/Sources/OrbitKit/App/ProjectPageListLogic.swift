import Foundation

/// The project page's blocks, in the order the page draws them. The page's List draws exactly one
/// row per block through one ForEach; a block with nothing to say draws no row (its own builder
/// returns an empty view), so the array is the same for every project.
///
/// The web's Agent-First order (docs/mocks/project-page-agent-first; web 08c5f5b889, b8a274686a, 558d004642):
/// the goal, then where the work stands and who coordinates it, then what needs the owner, then
/// the decisions — blockers, crossings, the plan and then the criteria it serves, the run queue — and
/// last the Details row with what it jumps to: where the work lands, How it runs, Instructions and
/// the task list.
public enum ProjectPageListRow: String, CaseIterable, Sendable, Identifiable {
    case header
    case goal
    case overview
    case coordinator
    case openItems
    case blockers
    case crossings
    case graph
    case criteria
    case runQueue
    case details
    case integrationLine
    case runSettings
    case instructions
    case tasks

    public var id: String { rawValue }
}

public enum ProjectPageListLogic {
    public static let rows = ProjectPageListRow.allCases
}

/// The open-items sheet's rows: the open items themselves, and — when the sheet has nothing else to
/// show — the sentence that says so. One array, so the sheet's List holds one ForEach.
public enum ProjectOpenItemsListRow: Equatable, Sendable, Identifiable {
    case openItems
    case empty

    public var id: String {
        switch self {
        case .openItems: "open-items"
        case .empty: "empty"
        }
    }
}

public enum ProjectOpenItemsListLogic {
    public static func rows(summaryCount: Int, hasStartRow: Bool,
                            hasDoneRow: Bool) -> [ProjectOpenItemsListRow] {
        [.openItems] + (summaryCount == 0 && !hasStartRow && !hasDoneRow ? [.empty] : [])
    }
}
