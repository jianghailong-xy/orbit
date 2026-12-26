import Foundation

public enum UiRelativeUnit: String, Sendable {
    case second, minute, hour, day, week, month, year
}

extension OrbitL10n {
    public func formatDate(_ date: Date, template: String = "yMMMd", timeZone: TimeZone = .current) -> String {
        let formatter = DateFormatter()
        formatter.locale = Locale(identifier: language.rawValue)
        formatter.timeZone = timeZone
        formatter.setLocalizedDateFormatFromTemplate(template)
        return formatter.string(from: date)
    }

    public func formatTime(_ date: Date, timeZone: TimeZone = .current) -> String {
        formatDate(date, template: "jm", timeZone: timeZone)
    }

    public func formatRelativeTime(_ value: Int, unit: UiRelativeUnit) -> String {
        let suffix = value < 0 ? "Ago" : "FromNow"
        return t("common." + unit.rawValue + suffix, ["count": .number(abs(value))])
    }

    public func formatNumber(_ value: Double) -> String {
        let formatter = NumberFormatter()
        formatter.locale = Locale(identifier: language.rawValue)
        formatter.numberStyle = .decimal
        return formatter.string(from: NSNumber(value: value)) ?? String(value)
    }
}
