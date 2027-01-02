import Foundation

// Settings → Billing (docs/account-balance-design.md §6.6; web `BillingPage.tsx` and `billing.tsx`):
// the account's plan, balance, period core-hours, balance history, and the cloud-time notice shared
// with Settings → Sandboxes.

public struct BillingLimitView: Decodable, Equatable, Sendable {
    public let state: String // "LOW" | "EMPTY" | "PLAN_NOT_STARTED"
    public let minutes: Int?
    public let reason: String
    public let remedy: String // "BALANCE" | "CAP" | "PLAN"
    public let planEnded: Bool?

    public init(state: String, minutes: Int? = nil, reason: String, remedy: String, planEnded: Bool? = nil) {
        self.state = state
        self.minutes = minutes
        self.reason = reason
        self.remedy = remedy
        self.planEnded = planEnded
    }
}

public struct BillingMoneyView: Decodable, Equatable, Sendable {
    public let currency: String // "USD" | "CNY"
    public let planPrice: Double?
    public let coreHourPrice: Double?
    public let extraCost: Double
    public let available: Double
    public let spendCap: Double?

    public init(currency: String, planPrice: Double? = nil, coreHourPrice: Double? = nil,
                extraCost: Double = 0, available: Double = 0, spendCap: Double? = nil) {
        self.currency = currency
        self.planPrice = planPrice
        self.coreHourPrice = coreHourPrice
        self.extraCost = extraCost
        self.available = available
        self.spendCap = spendCap
    }
}

public struct BillingPeriodView: Decodable, Equatable, Sendable {
    public let startsAt: String
    public let endsAt: String
    public let includedCoreHours: Double

    public init(startsAt: String, endsAt: String, includedCoreHours: Double) {
        self.startsAt = startsAt
        self.endsAt = endsAt
        self.includedCoreHours = includedCoreHours
    }
}

public struct BillingHeldView: Decodable, Equatable, Sendable {
    public let reason: String
    public let sandboxes: Int

    public init(reason: String, sandboxes: Int) {
        self.reason = reason
        self.sandboxes = sandboxes
    }
}

public struct AccountBillingView: Decodable, Equatable, Sendable {
    public let plan: String? // "FREE" | "PRO" | "TEAM" | nil
    public let seats: Int?
    public let nextSeats: Int?
    public let renews: Bool
    public let period: BillingPeriodView?
    public let usedCoreHours: Double
    public let extraCoreHours: Double
    public let unchargedCoreHours: Double
    public let limit: BillingLimitView?
    public let held: [BillingHeldView]
    public let runningKinds: [String]
    public let money: BillingMoneyView?
    /// True when the JSON payload carried the `money` key (either an object or `null`, meaning an owner read);
    /// false when the server omitted `money` (non-owner team members who do not see amounts).
    public let hasMoneyField: Bool

    public init(plan: String?, seats: Int? = nil, nextSeats: Int? = nil, renews: Bool = true,
                period: BillingPeriodView? = nil, usedCoreHours: Double = 0, extraCoreHours: Double = 0,
                unchargedCoreHours: Double = 0, limit: BillingLimitView? = nil,
                held: [BillingHeldView] = [], runningKinds: [String] = [],
                money: BillingMoneyView? = nil, hasMoneyField: Bool = true) {
        self.plan = plan
        self.seats = seats
        self.nextSeats = nextSeats
        self.renews = renews
        self.period = period
        self.usedCoreHours = usedCoreHours
        self.extraCoreHours = extraCoreHours
        self.unchargedCoreHours = unchargedCoreHours
        self.limit = limit
        self.held = held
        self.runningKinds = runningKinds
        self.money = money
        self.hasMoneyField = hasMoneyField
    }

    private enum CodingKeys: String, CodingKey {
        case plan, seats, nextSeats, renews, period, usedCoreHours, extraCoreHours, unchargedCoreHours
        case limit, held, runningKinds, money
    }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: CodingKeys.self)
        plan = try c.decodeIfPresent(String.self, forKey: .plan)
        seats = try c.decodeIfPresent(Int.self, forKey: .seats)
        nextSeats = try c.decodeIfPresent(Int.self, forKey: .nextSeats)
        renews = try c.decodeIfPresent(Bool.self, forKey: .renews) ?? false
        period = try c.decodeIfPresent(BillingPeriodView.self, forKey: .period)
        usedCoreHours = try c.decodeIfPresent(Double.self, forKey: .usedCoreHours) ?? 0
        extraCoreHours = try c.decodeIfPresent(Double.self, forKey: .extraCoreHours) ?? 0
        unchargedCoreHours = try c.decodeIfPresent(Double.self, forKey: .unchargedCoreHours) ?? 0
        limit = try c.decodeIfPresent(BillingLimitView.self, forKey: .limit)
        held = try c.decodeIfPresent([BillingHeldView].self, forKey: .held) ?? []
        runningKinds = try c.decodeIfPresent([String].self, forKey: .runningKinds) ?? []
        hasMoneyField = c.contains(.money)
        money = try c.decodeIfPresent(BillingMoneyView.self, forKey: .money)
    }
}

public struct BillingEntryView: Decodable, Identifiable, Equatable, Sendable {
    public let id: String
    public let kind: String // "GRANT" | "CHARGE" | "ADJUSTMENT"
    public let at: String
    public let currency: String
    public let amount: Double
    public let coreHours: Double?
    public let reason: String?

    public init(id: String, kind: String, at: String, currency: String, amount: Double,
                coreHours: Double? = nil, reason: String? = nil) {
        self.id = id
        self.kind = kind
        self.at = at
        self.currency = currency
        self.amount = amount
        self.coreHours = coreHours
        self.reason = reason
    }
}

public struct BillingEntryPage: Decodable, Equatable, Sendable {
    public let entries: [BillingEntryView]
    public let nextBefore: String?

    public init(entries: [BillingEntryView], nextBefore: String? = nil) {
        self.entries = entries
        self.nextBefore = nextBefore
    }
}

public enum AccountBilling {
    public struct Notice: Equatable, Sendable {
        public enum Tone: Equatable, Sendable { case warning, error }
        public let tone: Tone
        public let title: String
        public let description: String
    }

    /// Whether `hostname` is `orbitd.work` or `www.orbitd.work` (web `isOrbitdWorkHost`).
    public static func isOrbitdWorkHost(_ hostname: String?) -> Bool {
        guard let host = hostname?.lowercased() else { return false }
        return host == "orbitd.work" || host == "www.orbitd.work"
    }

    /// Zero-balance view for an owner on Free whose account has no currency yet (`PRICE_LIST`: CNY 0.20, USD 0.04).
    public static func noBalanceYet(hostname: String? = nil) -> BillingMoneyView {
        let cny = isOrbitdWorkHost(hostname)
        return BillingMoneyView(currency: cny ? "CNY" : "USD", planPrice: nil,
                                coreHourPrice: cny ? 0.2 : 0.04, extraCost: 0, available: 0, spendCap: nil)
    }

    /// Resolved `money` to display on Billing: `view.money`, or `noBalanceYet` when `hasMoneyField` is true, `money` is nil, and `plan == "FREE"`.
    public static func resolvedMoney(for view: AccountBillingView, hostname: String? = nil) -> BillingMoneyView? {
        if let money = view.money { return money }
        if view.hasMoneyField && view.plan == "FREE" { return noBalanceYet(hostname: hostname) }
        return nil
    }

    /// "Feb 14" in UTC, matching web `billingDay`.
    public static func billingDay(_ iso: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let date = RelativeTime.parse(iso) else { return iso }
        return l10n.formatDate(date, template: "MMMd", timeZone: TimeZone(secondsFromGMT: 0)!)
    }

    /// "¥99.00", "−$1.20", "¥99" (`whole = true` omits `.00` on integer amounts), matching web `moneyText` narrowSymbol.
    public static func moneyText(_ amount: Double, currency: String, whole: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let absAmount = abs(amount)
        let isWhole = whole && abs(absAmount.rounded() - absAmount) < 1e-9
        let digits = isWhole ? 0 : 2
        let nf = NumberFormatter()
        nf.locale = Locale(identifier: l10n.language.rawValue)
        nf.numberStyle = .decimal
        nf.usesGroupingSeparator = true
        nf.minimumFractionDigits = digits
        nf.maximumFractionDigits = digits
        let num = nf.string(from: NSNumber(value: absAmount)) ?? String(format: "%.\(digits)f", absAmount)
        let symbol = currency == "CNY" ? "¥" : "$"
        let text = "\(symbol)\(num)"
        let nonZero = num.contains { $0 >= "1" && $0 <= "9" }
        return (amount < 0 && nonZero) ? "−\(text)" : text
    }

    public static func planTitle(_ plan: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch plan {
        case "FREE": return l10n.t(OrbitL10n.Settings.billingPlanFree)
        case "PRO":  return l10n.t(OrbitL10n.Settings.billingPlanPro)
        case "TEAM": return l10n.t(OrbitL10n.Settings.billingPlanTeam)
        default:     return l10n.t(OrbitL10n.Settings.billingPlanNone)
        }
    }

    public static func planDescription(_ view: AccountBillingView, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let plan = view.plan else { return nil }
        if plan == "FREE" {
            return l10n.t(OrbitL10n.Settings.billingFreeLine, [
                "hours": .text(AccountSandboxes.coreHoursNumber(view.period?.includedCoreHours ?? 0, l10n: l10n)),
            ])
        }
        guard let period = view.period else { return nil }
        let date = billingDay(period.endsAt, l10n: l10n)
        let price = view.money.flatMap { m in m.planPrice.map { (each: $0, currency: m.currency) } }
        let cost: String?
        if let seats = view.seats {
            if let price {
                cost = l10n.t(OrbitL10n.Settings.billingSeatsPrice, [
                    "seats": .number(seats),
                    "price": .text(moneyText(price.each, currency: price.currency, whole: true, l10n: l10n)),
                    "total": .text(moneyText(price.each * Double(seats), currency: price.currency, whole: true, l10n: l10n)),
                ])
            } else {
                cost = l10n.t(OrbitL10n.Settings.billingSeats, ["seats": .number(seats)])
            }
        } else if let price {
            cost = l10n.t(OrbitL10n.Settings.billingPrice, [
                "price": .text(moneyText(price.each, currency: price.currency, whole: true, l10n: l10n)),
            ])
        } else {
            cost = nil
        }
        let renewLine = l10n.t(view.renews ? OrbitL10n.Settings.billingRenewsOn : OrbitL10n.Settings.billingEndsOn, ["date": .text(date)])
        let nextSeatsLine = view.nextSeats.map {
            l10n.t(OrbitL10n.Settings.billingNextSeats, ["seats": .number($0), "date": .text(date)])
        }
        return [cost, renewLine, nextSeatsLine].compactMap { $0 }.joined(separator: " ")
    }

    public static func balanceUseLine(_ money: BillingMoneyView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let price = money.coreHourPrice else {
            return l10n.t(OrbitL10n.Settings.billingBalanceUnused)
        }
        let hours = Int(floor(max(0, money.available) / price + 1e-6))
        if hours > 0 {
            return l10n.t(OrbitL10n.Settings.billingBalanceHours, [
                "hours": .text(AccountSandboxes.coreHoursNumber(Double(hours), l10n: l10n)),
            ])
        }
        return l10n.t(OrbitL10n.Settings.billingBalanceNone)
    }

    public static func notice(for billing: AccountBillingView?, low: Bool = false, l10n: OrbitL10n = OrbitL10n(.en)) -> Notice? {
        guard let billing, let limit = billing.limit else { return nil }
        if limit.state == "LOW" && !low { return nil }
        let waiting = billing.held.reduce(0) { $0 + $1.sandboxes }
        let comesBack: String? = (billing.renews && billing.period != nil)
            ? l10n.t(OrbitL10n.Settings.billingHoursBack, ["date": .text(billingDay(billing.period!.endsAt, l10n: l10n))])
            : nil
        let remedyKey: String = {
            if limit.planEnded == true { return OrbitL10n.Settings.billingRemedyPlanEnded }
            switch limit.remedy {
            case "CAP": return OrbitL10n.Settings.billingRemedyCap
            case "PLAN": return OrbitL10n.Settings.billingRemedyPlan
            default: return OrbitL10n.Settings.billingRemedyBalance
            }
        }()
        let remedy = l10n.t(remedyKey)
        if limit.state == "LOW" {
            let running = billing.runningKinds
            let files: String? = running.isEmpty ? nil : filesLine(running, l10n: l10n)
            let desc = [
                l10n.t(running.isEmpty ? OrbitL10n.Settings.billingLowWaits : OrbitL10n.Settings.billingLowStops),
                files,
                remedy,
            ].compactMap { $0 }.joined(separator: " ")
            return Notice(
                tone: .warning,
                title: l10n.t(OrbitL10n.Settings.billingLowTitle, ["minutes": .number(limit.minutes ?? 1)]),
                description: desc
            )
        }
        let baseTitle: String = {
            if limit.state == "PLAN_NOT_STARTED" {
                return l10n.t(limit.planEnded == true ? OrbitL10n.Settings.billingPlanEnded : OrbitL10n.Settings.billingPlanNotStarted)
            }
            switch limit.reason {
            case "BALANCE_EMPTY": return l10n.t(OrbitL10n.Settings.billingEmptyBalance)
            case "SPEND_CAP": return l10n.t(OrbitL10n.Settings.billingEmptyCap)
            default: return l10n.t(OrbitL10n.Settings.billingEmptyCoreHours)
            }
        }()
        let title = [
            baseTitle,
            waiting > 0 ? l10n.t(OrbitL10n.Settings.billingWaiting, ["count": .number(waiting)]) : nil,
        ].compactMap { $0 }.joined(separator: " ")
        let desc = [
            remedy,
            limit.state == "EMPTY" ? comesBack : nil,
        ].compactMap { $0 }.joined(separator: " ")
        return Notice(tone: .error, title: title, description: desc)
    }

    private static func filesLine(_ kinds: [String], l10n: OrbitL10n) -> String {
        let ephemeralKinds = kinds.filter { $0 == "ANDROID" || $0 == "WINDOWS" || $0 == "MACOS" }
        if ephemeralKinds.isEmpty { return l10n.t(OrbitL10n.Settings.billingKeepsFiles) }
        let names = ephemeralKinds.compactMap { SandboxOS(rawValue: $0)?.title(l10n) }
        let list = AccountServices.listText(names, l10n: l10n)
        let key = kinds.contains("LINUX") ? OrbitL10n.Settings.billingLosesFilesNotLinux : OrbitL10n.Settings.billingLosesFiles
        return l10n.t(key, ["kinds": .text(list)])
    }

    public static func entryTitle(_ entry: BillingEntryView, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch entry.kind {
        case "GRANT": return l10n.t(OrbitL10n.Settings.billingEntryGrant)
        case "ADJUSTMENT": return l10n.t(OrbitL10n.Settings.billingEntryAdjustment)
        default: return l10n.t(entry.amount > 0 ? OrbitL10n.Settings.billingEntryCorrection : OrbitL10n.Settings.billingEntryCharge)
        }
    }

    public static func entryDetail(_ entry: BillingEntryView, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        if entry.kind == "CHARGE" {
            return entry.coreHours.map {
                l10n.t(OrbitL10n.Settings.billingEntryHours, ["hours": .text(AccountSandboxes.coreHoursNumber(abs($0), l10n: l10n))])
            }
        }
        return entry.reason.flatMap { $0.isEmpty ? nil : $0 }
    }
}
