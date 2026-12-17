/// The ordered workspace row menu (docs/mocks/workspace-row-menu).
public enum WorkspaceRowMenuItem: Hashable, Sendable {
    case wakeMachine, newSession, divider, addMachine, settings

    public static func items(for workspace: Agent, managedStatus: ManagedRunnerStatus?) -> [Self] {
        let github = workspace.source == "GITHUB"
        let hasMachine = github ? workspace.machines?.isEmpty == false : workspace.runnerId != nil
        var items: [Self] = []
        if managedStatus?.actions.canWake == true,
           ManagedRunnerLogic.row(runnerID: workspace.runnerId, status: managedStatus)?.asleep == true {
            items.append(.wakeMachine)
        }
        if github && !hasMachine { items.append(.addMachine) }
        if hasMachine { items.append(.newSession) }
        if !items.isEmpty { items.append(.divider) }
        if github && hasMachine { items.append(.addMachine) }
        items.append(.settings)
        return items
    }
}
