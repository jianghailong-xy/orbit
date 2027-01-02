#if os(macOS)
import SwiftUI
import OrbitKit

/// Shared cloud-time warning/error notice shown on Settings → Billing (`low = false`) and Settings → Sandboxes (`low = true`),
/// mirroring web's `BillingNotice` (`src/web/src/pages/settings/billing.tsx`).
struct MacBillingNoticeView: View {
    @Environment(\.l10n) private var l10n
    let billing: AccountBillingView?
    var low: Bool = false

    var body: some View {
        if let notice = AccountBilling.notice(for: billing, low: low, l10n: l10n) {
            let isError = notice.tone == .error
            let fill = isError ? OrbitTokens.Palette.errorSolid.opacity(0.10) : OrbitTokens.Palette.warningBg
            let border = isError ? OrbitTokens.Palette.errorSolid.opacity(0.32) : OrbitTokens.Palette.warningBorder
            let iconColor = isError ? OrbitTokens.Palette.errorSolid : OrbitTokens.Palette.warningSolid

            HStack(alignment: .top, spacing: 10) {
                Image(systemName: isError ? "exclamationmark.circle.fill" : "exclamationmark.triangle.fill")
                    .font(.orbitListTitle)
                    .foregroundStyle(iconColor)
                    .padding(.top, 1)
                VStack(alignment: .leading, spacing: 3) {
                    Text(notice.title)
                        .font(.orbitSubtext.weight(.semibold))
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .fixedSize(horizontal: false, vertical: true)
                    if !notice.description.isEmpty {
                        Text(notice.description)
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, 14)
            .padding(.vertical, 12)
            .background(fill, in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                .strokeBorder(border, lineWidth: 1))
        }
    }
}

/// Settings → Billing on macOS (`docs/account-balance-design.md` §6.6): 1:1 structural and behavioral parity with
/// web's `BillingPage.tsx`.
struct SettingsMacBillingPage: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n

    var body: some View {
        let store = model.billing
        let view = store?.view
        let money = view.flatMap { AccountBilling.resolvedMoney(for: $0, hostname: model.baseURL?.host) }

        SettingsMacPageBody {
            if let view {
                VStack(alignment: .leading, spacing: 28) {
                    if AccountBilling.notice(for: view, low: false, l10n: l10n) != nil {
                        MacBillingNoticeView(billing: view, low: false)
                    }

                    planCard(view)

                    if let money, !(money.coreHourPrice == nil && money.available == 0) {
                        balanceSection(view: view, money: money)
                    }

                    coreHoursSection(view: view)

                    if money != nil {
                        historySection(store: store)
                    }
                }
            } else if let store, store.loadState.lastLoadFailed, !store.loadState.hasLoaded {
                SettingsMacCard {
                    SettingsMacRow(title: l10n.t(OrbitL10n.Settings.billingCouldNotLoad),
                                   description: store.errorText,
                                   first: true) {
                        Button(l10n.t(OrbitL10n.Common.feedbackTryAgain)) {
                            Task { await store.load() }
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                    }
                }
            } else {
                ProgressView()
                    .frame(maxWidth: .infinity)
                    .padding(.vertical, 32)
            }
        }
        .task {
            await model.billing?.load()
            if model.accounts.team != nil, model.accounts.members == nil {
                await model.accounts.loadTeam()
            }
            await ViewPoll.run(model, every: 60, inFlight: { 60 }) {
                await model.billing?.load()
            }
        }
    }

    private func planCard(_ view: AccountBillingView) -> some View {
        SettingsMacCard {
            SettingsMacRow(title: AccountBilling.planTitle(view.plan, l10n: l10n),
                           description: AccountBilling.planDescription(view, l10n: l10n),
                           first: true) {
                EmptyView()
            }
        }
    }

    private func balanceSection(view: AccountBillingView, money: BillingMoneyView) -> some View {
        let amount = { (val: Double) in AccountBilling.moneyText(val, currency: money.currency, l10n: l10n) }
        let showCap = view.money != nil && money.coreHourPrice != nil
        return SettingsMacSection(title: l10n.t(OrbitL10n.Settings.billingBalance)) {
            SettingsMacCard {
                VStack(alignment: .leading, spacing: 6) {
                    Text(amount(money.available))
                        .font(.orbitSandboxHeroFigure)
                        .monospacedDigit()
                        .foregroundStyle(OrbitTokens.Palette.text1)

                    if view.money != nil {
                        Text(AccountBilling.balanceUseLine(money, l10n: l10n))
                            .font(.orbitSubtext)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                    }

                    if view.plan == "FREE", let price = money.coreHourPrice {
                        Text(l10n.t(OrbitL10n.Settings.billingBalanceFree, ["price": .text(amount(price))]))
                            .font(.orbitSubtext)
                            .foregroundStyle(OrbitTokens.Palette.text2)
                            .fixedSize(horizontal: false, vertical: true)
                    }

                    if money.coreHourPrice != nil, view.limit?.state != "EMPTY" {
                        Text(l10n.t(OrbitL10n.Settings.billingRemedyBalance))
                            .font(.orbitNote)
                            .foregroundStyle(OrbitTokens.Palette.text3)
                            .fixedSize(horizontal: false, vertical: true)
                            .padding(.top, 2)
                    }
                }
                .padding(.vertical, 16)

                if showCap {
                    let capDesc = [
                        money.spendCap.map { cap in
                            l10n.t(OrbitL10n.Settings.billingCapAmount, ["cap": .text(amount(cap)), "used": .text(amount(money.extraCost))])
                        } ?? l10n.t(OrbitL10n.Settings.billingCapNone),
                        l10n.t(OrbitL10n.Settings.billingCapSetBy),
                    ].joined(separator: " ")
                    SettingsMacRow(title: l10n.t(OrbitL10n.Settings.billingCap),
                                   description: capDesc,
                                   first: false) {
                        EmptyView()
                    }
                }
            }
        }
    }

    @ViewBuilder
    private func coreHoursSection(view: AccountBillingView) -> some View {
        let inTeam = model.accounts.team != nil
        if let period = view.period {
            let used = view.usedCoreHours
            let extra = view.extraCoreHours
            let uncharged = view.unchargedCoreHours
            let span = max(used, period.includedCoreHours)
            let includedShare = span > 0 ? max(0, (used - extra - uncharged) / span) : 0
            let unchargedShare = span > 0 && uncharged > 0 ? max(0, uncharged / span) : 0
            let extraShare = span > 0 && extra > 0 ? max(0, extra / span) : 0
            let hours = { (v: Double) in AccountSandboxes.coreHoursNumber(v, l10n: l10n) }
            let periodLabel = l10n.t(OrbitL10n.Settings.billingPeriod, [
                "from": .text(AccountBilling.billingDay(period.startsAt, l10n: l10n)),
                "to": .text(AccountBilling.billingDay(period.endsAt, l10n: l10n)),
            ])
            let usedSegs = (extra > 0 || uncharged > 0)
                ? l10n.segments(OrbitL10n.Settings.billingUsed, ["used": .text(hours(used))])
                : l10n.segments(OrbitL10n.Settings.billingUsedOf, ["used": .text(hours(used)), "included": .text(hours(period.includedCoreHours))])

            SettingsMacSection(
                title: l10n.t(OrbitL10n.Settings.billingCoreHours),
                action: AnyView(Text(periodLabel).font(.orbitNote).foregroundStyle(OrbitTokens.Palette.text3))
            ) {
                SettingsMacCard {
                    VStack(alignment: .leading, spacing: 10) {
                        MacRichSegmentsText(segments: usedSegs, baseFont: .orbitListTitle, boldFont: .orbitListTitle.weight(.semibold))
                            .foregroundStyle(OrbitTokens.Palette.text1)

                        coreHoursBar(included: includedShare, uncharged: unchargedShare, extra: extraShare)

                        HStack(spacing: 16) {
                            legendDot(color: OrbitTokens.Palette.brand,
                                      label: view.plan == "TEAM"
                                          ? l10n.t(OrbitL10n.Settings.billingIncludedTeam, ["hours": .text(hours(period.includedCoreHours))])
                                          : l10n.t(OrbitL10n.Settings.billingIncluded, [
                                              "hours": .text(hours(period.includedCoreHours)),
                                              "plan": .text(AccountBilling.planTitle(view.plan ?? "FREE", l10n: l10n)),
                                          ]))
                            if uncharged > 0 {
                                legendDot(color: OrbitTokens.Palette.text3,
                                          label: l10n.t(OrbitL10n.Settings.billingUncharged, ["hours": .text(hours(uncharged))]))
                            }
                            if extra > 0 {
                                let extraLabel: String = {
                                    if let m = view.money, let price = m.coreHourPrice {
                                        return l10n.t(OrbitL10n.Settings.billingExtraCost, [
                                            "hours": .text(hours(extra)),
                                            "price": .text(AccountBilling.moneyText(price, currency: m.currency, l10n: l10n)),
                                            "cost": .text(AccountBilling.moneyText(m.extraCost, currency: m.currency, l10n: l10n)),
                                        ])
                                    }
                                    return l10n.t(OrbitL10n.Settings.billingExtra, ["hours": .text(hours(extra))])
                                }()
                                legendDot(color: OrbitTokens.Palette.warningSolid, label: extraLabel)
                            }
                        }

                        if view.limit == nil || view.limit?.state == "LOW" {
                            ForEach(view.held, id: \.reason) { item in
                                Text(l10n.t(OrbitL10n.Settings.billingHeldLine, [
                                    "count": .number(item.sandboxes),
                                    "reason": .text(AccountSandboxes.holdReasonText(item.reason, l10n: l10n)),
                                ]))
                                .font(.orbitNote)
                                .foregroundStyle(OrbitTokens.Palette.text2)
                            }
                        }

                        if inTeam && !view.hasMoneyField {
                            ownersSeeLine
                        }
                    }
                    .padding(.vertical, 16)

                    if model.user?.sandboxesAvailable == true {
                        SettingsMacRow(title: l10n.t(OrbitL10n.Settings.billingUsedBy), first: false) {
                            Button(l10n.t(OrbitL10n.Settings.billingSeeUsage)) {
                                model.openSettings(page: .sandboxes)
                            }
                            .buttonStyle(MacWebButtonStyle(kind: .link, small: true))
                        }
                    }
                }
            }
        } else if inTeam && !view.hasMoneyField {
            ownersSeeLine
        }
    }

    private func coreHoursBar(included: Double, uncharged: Double, extra: Double) -> some View {
        let parts: [(Double, Color)] = [
            (included, OrbitTokens.Palette.brand),
            (uncharged, OrbitTokens.Palette.text3),
            (extra, OrbitTokens.Palette.warningSolid),
        ].filter { $0.0 > 0 }
        return GeometryReader { proxy in
            let gaps = CGFloat(max(parts.count - 1, 0)) * 2
            let room = max(0, proxy.size.width - gaps)
            HStack(spacing: 2) {
                ForEach(Array(parts.enumerated()), id: \.offset) { _, part in
                    Rectangle()
                        .fill(part.1)
                        .frame(width: room * min(1, part.0))
                }
            }
            .frame(width: proxy.size.width, alignment: .leading)
            .background(OrbitTokens.Palette.fillMuted)
            .clipShape(Capsule())
        }
        .frame(height: 8)
        .accessibilityHidden(true)
    }

    private func legendDot(color: Color, label: String) -> some View {
        HStack(spacing: 6) {
            Circle().fill(color).frame(width: 8, height: 8)
            Text(label)
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text2)
        }
    }

    @ViewBuilder
    private var ownersSeeLine: some View {
        let owners = (model.accounts.members?.members ?? [])
            .filter { $0.role == .owner }
            .map(\.shownName)
        if !owners.isEmpty {
            let names = owners.joined(separator: l10n.t(OrbitL10n.Settings.servicesListComma))
            Text(l10n.t(OrbitL10n.Settings.billingOwnersSee, ["names": .text(names)]))
                .font(.orbitNote)
                .foregroundStyle(OrbitTokens.Palette.text3)
        }
    }

    private func historySection(store: BillingModel?) -> some View {
        let entries = store?.entries ?? []
        let loadState = store?.entriesLoadState ?? ListLoadState()
        return SettingsMacSection(title: l10n.t(OrbitL10n.Settings.billingHistory)) {
            SettingsMacCard {
                if loadState.lastLoadFailed && entries.isEmpty {
                    SettingsMacRow(title: l10n.t(OrbitL10n.Settings.billingCouldNotLoad),
                                   description: store?.entriesErrorText,
                                   first: true) {
                        Button(l10n.t(OrbitL10n.Common.feedbackTryAgain)) {
                            Task { await store?.loadEntriesFirstPage() }
                        }
                        .buttonStyle(MacWebButtonStyle(small: true))
                    }
                } else if !loadState.hasLoaded {
                    ProgressView()
                        .frame(maxWidth: .infinity)
                        .padding(.vertical, 20)
                } else if entries.isEmpty {
                    Text(l10n.t(OrbitL10n.Settings.billingHistoryEmpty))
                        .font(.orbitSubtext)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.vertical, 14)
                } else {
                    ForEach(Array(entries.enumerated()), id: \.element.id) { index, entry in
                        historyEntryRow(entry, first: index == 0)
                    }
                    if store?.nextBefore != nil {
                        HStack {
                            Button(l10n.t(OrbitL10n.Settings.sandboxesShowMore)) {
                                Task { await store?.loadMoreEntries() }
                            }
                            .buttonStyle(MacWebButtonStyle(small: true))
                            .disabled(store?.entriesLoadingMore == true)
                            Spacer()
                        }
                        .padding(.vertical, 12)
                        .overlay(alignment: .top) {
                            Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1)
                        }
                    }
                }
            }
        }
        .task {
            if store?.entriesLoadState.hasLoaded != true {
                await store?.loadEntriesFirstPage()
            }
        }
    }

    private func historyEntryRow(_ entry: BillingEntryView, first: Bool) -> some View {
        let adds = entry.amount > 0
        let amountText = (adds ? "+" : "") + AccountBilling.moneyText(entry.amount, currency: entry.currency, l10n: l10n)
        return HStack(alignment: .firstTextBaseline, spacing: 12) {
            Text(AccountBilling.billingDay(entry.at, l10n: l10n))
                .font(.orbitSubtext)
                .foregroundStyle(OrbitTokens.Palette.text3)
                .frame(width: 72, alignment: .leading)

            VStack(alignment: .leading, spacing: 2) {
                Text(AccountBilling.entryTitle(entry, l10n: l10n))
                    .font(.orbitListTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                if let detail = AccountBilling.entryDetail(entry, l10n: l10n) {
                    Text(detail)
                        .font(.orbitNote)
                        .foregroundStyle(OrbitTokens.Palette.text2)
                }
            }
            .frame(maxWidth: .infinity, alignment: .leading)

            Text(amountText)
                .font(.orbitListTitle)
                .monospacedDigit()
                .foregroundStyle(adds ? OrbitTokens.Palette.successSolid : OrbitTokens.Palette.text1)
        }
        .padding(.vertical, 12)
        .overlay(alignment: .top) {
            if !first { Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(height: 1) }
        }
    }
}

/// Renders `[OrbitL10n.Segment]` inline as a single `Text`, turning `<0>...</0>` into `boldFont`.
struct MacRichSegmentsText: View {
    let segments: [OrbitL10n.Segment]
    var baseFont: Font = .orbitSubtext
    var boldFont: Font = .orbitSubtext.weight(.semibold)

    var body: some View {
        Self.build(segments, bold: false, baseFont: baseFont, boldFont: boldFont)
    }

    private static func build(_ list: [OrbitL10n.Segment], bold: Bool, baseFont: Font, boldFont: Font) -> Text {
        var out = Text(verbatim: "")
        for item in list {
            switch item {
            case .text(let s):
                out = out + Text(verbatim: s).font(bold ? boldFont : baseFont)
            case .tag(_, let children):
                out = out + build(children, bold: true, baseFont: baseFont, boldFont: boldFont)
            }
        }
        return out
    }
}
#endif
