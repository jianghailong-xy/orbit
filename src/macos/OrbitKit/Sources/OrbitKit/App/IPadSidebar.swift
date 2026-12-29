/// When the iPad's first column shows. The reader's remembered choice stands while the window has room; while the
/// shell wants the width (portrait, a docked chat or task) the column is folded, and one opened by hand then is
/// open only for the time being. The keyboard and the composer's focus are no part of it.
public enum IPadSidebar {
    /// - Parameters:
    ///   - wantsFold: the shell wants the column's width.
    ///   - temporary: what the reader chose by hand while the shell wants the width; nil when nothing.
    ///   - remembered: what the reader last chose with room for the column.
    public static func shows(wantsFold: Bool, temporary: Bool?, remembered: Bool) -> Bool {
        wantsFold ? temporary ?? false : remembered
    }

    /// Whether the window is taller than wide. The keyboard shortens the shell's own height and is counted in its
    /// bottom inset instead, so the insets are added back: typing in portrait must not read as landscape.
    public static func isPortrait(width: Double, height: Double, horizontalInsets: Double, verticalInsets: Double) -> Bool {
        width + horizontalInsets < height + verticalInsets
    }
}
