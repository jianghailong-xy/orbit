import Foundation

/// Pure layout and sizing rules shared by every macOS right sidebar (`MacRightSidebar.swift`):
/// Task, Project Sessions, Wiki Chat, Scheduled Chat, and Drive Chat / File Details.
public enum MacRightSidebarLayout {
    /// How a right sidebar sits relative to the main panel.
    public enum Placement: Equatable, Sendable {
        /// Side-by-side rounded card separated from the main panel by the 8pt canvas gap.
        case docked
        /// Floating rounded card overlaid on the trailing edge of a narrow window.
        case overlay
    }

    /// Standard window width threshold from which chat right sidebars dock beside the page
    /// instead of floating over it (matches web `WIKI_CHAT_WIDTH.docked` and `ScheduledChatLogic.columnWindowMin`).
    public static let chatDockedWindowMin: Double = 1200

    /// Horizontal breathing room kept visible on the leading side of a floating overlay panel.
    public static let overlayLeadingMargin: Double = 40

    /// Clamps a desired width to its allowed drag range.
    public static func clamped(_ width: Double, in range: ClosedRange<Double>) -> Double {
        Swift.min(Swift.max(width, range.lowerBound), range.upperBound)
    }

    /// Floating overlay width clamped so at least `overlayLeadingMargin` of the underlying panel stays visible.
    public static func overlayWidth(desired: Double, minWidth: Double, availableWidth: Double) -> Double {
        let cap = availableWidth > 0 ? Swift.max(minWidth, availableWidth - overlayLeadingMargin) : desired
        return Swift.min(Swift.max(desired, minWidth), cap)
    }

    /// Docked or overlay placement for chat right sidebars (Wiki, Scheduled, Drive) from the window width.
    /// Before the first layout measurement (`windowWidth <= 0`), defaults to `.docked` to avoid a flash.
    public static func chatPlacement(windowWidth: Double) -> Placement {
        guard windowWidth > 0 else { return .docked }
        return windowWidth >= chatDockedWindowMin ? .docked : .overlay
    }

    /// The assistant's width until it is dragged, as on the web (`useHelpPanelWidth`).
    public static let assistantWidth: Double = 380

    /// Docked or overlay placement for the assistant, which opens over any page: docked as a chat is, while the page
    /// beside it (a conversation, without its list) keeps the width one keeps beside the Project Sessions column.
    /// `pageWidth` is the page's before the assistant takes its share; `<= 0` is not measured yet.
    public static func assistantPlacement(windowWidth: Double, pageWidth: Double, width: Double) -> Placement {
        guard chatPlacement(windowWidth: windowWidth) == .docked else { return .overlay }
        return pageWidth <= 0 || pageWidth - width >= SessionProjectSheet.minConversationWidthForColumn ? .docked : .overlay
    }

    /// Allowed drag range for a chat sidebar whose upper bound is half the available width
    /// (Wiki Chat and Drive Chat).
    public static func chatDragRange(availableWidth: Double,
                                     minWidth: Double = WikiChatLogic.Column.min,
                                     fallbackMax: Double = 640) -> ClosedRange<Double> {
        let upper = availableWidth > 0
            ? Swift.max(minWidth, WikiChatLogic.Column.max(availableWidth))
            : Swift.max(minWidth, fallbackMax)
        return minWidth...upper
    }

    /// Effective width for a chat sidebar given the user's persisted drag width (`<= 0` means untouched).
    public static func chatWidth(stored: Double, defaultWidth: Double, range: ClosedRange<Double>) -> Double {
        let candidate = stored > 0 ? stored : defaultWidth
        return clamped(candidate, in: range)
    }

    /// Allowed drag range for the docked Task right sidebar given the space available for
    /// conversation + sidebar (`availableDetailWidth`), keeping the conversation at least
    /// `TaskRunSidebarLayout.macMinConversationWidth`.
    public static func taskDragRange(availableDetailWidth: Double) -> ClosedRange<Double> {
        let upper = availableDetailWidth > 0
            ? Swift.min(TaskRunSidebarLayout.macDragMaxWidth,
                        Swift.max(TaskRunSidebarLayout.minWidth,
                                  availableDetailWidth - TaskRunSidebarLayout.macMinConversationWidth))
            : TaskRunSidebarLayout.macDragMaxWidth
        return TaskRunSidebarLayout.minWidth...upper
    }

    /// Effective docked width for the Task right sidebar: `nil` when too narrow to dock,
    /// otherwise the user's dragged width (clamped to `taskDragRange`) or the responsive default.
    public static func taskDockedWidth(stored: Double, autoWidth: Double?, availableDetailWidth: Double) -> Double? {
        guard let autoWidth else { return nil }
        let range = taskDragRange(availableDetailWidth: availableDetailWidth)
        let candidate = stored > 0 ? stored : autoWidth
        return clamped(candidate, in: range)
    }
}
