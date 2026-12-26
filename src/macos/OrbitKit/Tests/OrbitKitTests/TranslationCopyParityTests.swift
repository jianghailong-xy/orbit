import Foundation
import XCTest
@testable import OrbitKit

/// Settings › Translation says the same words on every client (project instructions: "Keep the copy
/// strings identical across clients"). `TranslationCopy` and `TranslationLanguage` carry the web's
/// words to iOS and macOS, and nothing in either build notices a word changed at one end only — so
/// each one is looked up in the web source it came from: the conversation's words in
/// `TRANSLATION_COPY` (src/web/src/lib/translation.ts), the Settings section's on the General page
/// (pages/settings/GeneralPage.tsx, its rows' titles and descriptions in src/shared/src/settingsIndex.ts), and the
/// languages in @orbit/shared translation.ts. A missing counterpart is a FAILURE, never an
/// `XCTSkip`.
final class TranslationCopyParityTests: XCTestCase {

    private static let lib = "src/web/src/lib/translation.ts"
    private static let settings = "src/web/src/pages/settings/GeneralPage.tsx"
    private static let settingsIndex = "src/shared/src/settingsIndex.ts"
    private static let shared = "src/shared/src/translation.ts"

    private enum ParityError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            "\(missingFile) was not found above this test file. Translation on iOS/macOS is one half of a "
                + "pair; if the web half moved, move this check with it rather than deleting it."
        }
        private var missingFile: String { if case .missing(let f) = self { return f } else { return "" } }
    }

    /// The source, with every run of whitespace made one space: where a long sentence or a JSX text
    /// node breaks its line is layout, the words are the contract.
    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.missing(relative)
    }

    private func assertContains(_ haystack: String, _ needle: String, in file: String,
                                line: UInt = #line) {
        XCTAssertTrue(haystack.contains(needle), "\(file) no longer says: \(needle)", line: line)
    }

    /// A JS string literal as the web writes it: single quotes, or double quotes when the words hold
    /// an apostrophe.
    private func literal(_ words: String) -> String {
        words.contains("'") ? "\"\(words)\"" : "'\(words)'"
    }

    /// The conversation's words are the catalog's `sessions.translation*` keys: the web's
    /// `TRANSLATION_COPY_KEYS` names each, and `TranslationCopy.Words` reads the same ones.
    func testTheConversationsWordsAreTheWebsCatalogKeys() throws {
        let web = try source(Self.lib)
        let swift = try source("src/macos/OrbitKit/Sources/OrbitKit/Models/Translation.swift")
        let pairs: [(String, String)] = [
            ("translated", "translationTranslated"),
            ("showOriginal", "translationShowOriginal"),
            ("hideOriginal", "translationHideOriginal"),
            ("showBoth", "translationShowBoth"),
            ("hideTranslation", "translationHideTranslation"),
            ("showTranslation", "translationShowTranslation"),
            ("original", "translationOriginal"),
            ("translating", "translationTranslating"),
            ("sendFailed", "translationFailGenericMessage"),
            ("retry", "translationRetry"),
            ("sendAsWritten", "translationSendAsWritten"),
            ("cancel", "translationCancel"),
            ("replyPending", "translationReplyPending"),
            ("replyFailed", "translationReplyFailed"),
        ]
        for (name, key) in pairs {
            assertContains(web, "\(name): 'sessions.\(key)',", in: Self.lib)
            assertContains(swift, "OrbitL10n.Sessions.\(key)", in: "Translation.swift")
        }
        let en = TranslationCopy.Words(OrbitL10n(.en))
        let zh = TranslationCopy.Words(OrbitL10n(.zhHans))
        XCTAssertEqual(en.showOriginal, "Show original")
        XCTAssertEqual(zh.showOriginal, "显示原文")
        XCTAssertEqual(zh.replyPending, OrbitL10n(.zhHans).t(OrbitL10n.Sessions.translationReplyPending))
        XCTAssertEqual(SessionTranslation.localized([.text("Translated"), .action("Show original", .flip)], OrbitL10n(.zhHans)),
                       [.text("已翻译"), .action("显示原文", .flip)])
    }

    func testTheSettingsCardsWordsAreTheWebs() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let web = try source(Self.settings)
        assertContains(web, "<SettingsSection title={t('settings.sectionTranslation')}>", in: Self.settings)
        XCTAssertEqual(en.t(OrbitL10n.Settings.sectionTranslation), TranslationCopy.title)
        XCTAssertEqual(en.t(OrbitL10n.Settings.translateConversations), TranslationCopy.translateConversations)
        XCTAssertEqual(en.t(OrbitL10n.Settings.translateConversationsDescription, ["language": .text("English")]),
                       TranslationCopy.translateConversationsHint(.en))
        assertContains(web, "t('settings.translateConversations')", in: Self.settings)
        assertContains(web, "t('settings.translateConversationsDescription',", in: Self.settings)
        for (titleKey, descKey, title, hint) in [
            ("settings.yourLanguage", "settings.yourLanguageDescription", TranslationCopy.yourLanguage, TranslationCopy.yourLanguageHint),
            ("settings.agentsWorkIn", "settings.agentsWorkInDescription", TranslationCopy.agentsWorkIn, TranslationCopy.agentsWorkInHint),
        ] {
            assertContains(web, "title={t('\(titleKey)')} description={t('\(descKey)')}", in: Self.settings)
            XCTAssertEqual(en.t(titleKey), title)
            XCTAssertEqual(en.t(descKey), hint)
            XCTAssertFalse(zh.t(titleKey).isEmpty)
        }
        // Both pickers over the one list.
        assertContains(web, "aria-label={t('settings.agentsWorkIn')}", in: Self.settings)
        XCTAssertEqual(web.components(separatedBy: "options={TRANSLATION_LANGUAGE_OPTIONS}").count - 1, 2,
                       "\(Self.settings): both pickers offer TRANSLATION_LANGUAGE_OPTIONS")
        assertContains(web, "t('settings.translationBilingualFootnote')", in: Self.settings)
        assertContains(web, "t('settings.translationFootnote')", in: Self.settings)
        XCTAssertEqual(en.t(OrbitL10n.Settings.translationBilingualFootnote), TranslationCopy.bilingualFootnote)
        XCTAssertEqual(en.t(OrbitL10n.Settings.translationFootnote), TranslationCopy.footnote)
        // Show both languages (02-bilingual.png): its row has a title only, and the footer's sentence.
        assertContains(web, "title={t('settings.showBothLanguages')}", in: Self.settings)
        assertContains(web, "aria-label={t('settings.showBothLanguages')}", in: Self.settings)
        XCTAssertEqual(en.t(OrbitL10n.Settings.showBothLanguages), TranslationCopy.showBothLanguages)
        assertContains(web, "segments('settings.translationUnavailable')", in: Self.settings)
        XCTAssertEqual(en.t(OrbitL10n.Settings.translationUnavailable), TranslationCopy.unavailable)
        XCTAssertFalse(zh.t(OrbitL10n.Settings.translationUnavailable).isEmpty)
    }

    func testTheLanguagesAreSharedsInItsOrder() throws {
        let shared = try source(Self.shared)
        let codes = TranslationLanguage.allCases.map { "'\($0.rawValue)'" }.joined(separator: ", ")
        // One code a line, with a trailing comma: collapsed, "[ 'en', …, 'bn', ] as const".
        assertContains(shared, "TRANSLATION_LANGUAGES = [ \(codes), ] as const", in: Self.shared)
        for lang in TranslationLanguage.allCases {
            let key = lang.rawValue.contains("-") ? "'\(lang.rawValue)'" : lang.rawValue
            assertContains(shared, "\(key): '\(lang.name)',", in: Self.shared)
        }
        assertContains(shared, "DEFAULT_TRANSLATION_LANGUAGE: TranslationLanguage = '\(TranslationLanguage.default.rawValue)'",
                       in: Self.shared)
        assertContains(shared, "DEFAULT_AGENT_LANGUAGE = '\(TranslationLanguage.agentDefault.rawValue)' satisfies TranslationLanguage",
                       in: Self.shared)
    }

    /// "Show English · N lines" and "Sent to the agent in English" are the same catalog keys as the web's,
    /// naming the agent language, and the collapse rule's numbers are shared's.
    func testTheCollapsedEnglishIsCountedAsTheWebCountsIt() throws {
        let web = try source(Self.lib)
        assertContains(web, "t('sessions.translationShowAgentOriginal', { language: translationLanguageName(agentLang, t), count: String(lines) })", in: Self.lib)
        assertContains(web, "t('sessions.translationSentToAgent', { language: translationLanguageName(agentLang, t) })", in: Self.lib)
        XCTAssertEqual(TranslationCopy.showEnglishLabel(lines: 9), "Show English · 9 lines")
        XCTAssertEqual(TranslationCopy.showEnglishLabel(lines: 9, .ja), "Show Japanese · 9 lines")
        XCTAssertEqual(TranslationCopy.sentToAgentLabel(.en), "Sent to the agent in English")
        XCTAssertEqual(TranslationCopy.sentToAgentLabel(.ru), "Sent to the agent in Russian")
        let zh = TranslationCopy.Words(OrbitL10n(.zhHans))
        XCTAssertEqual(zh.showEnglishLabel(lines: 9, .ja), "显示日语 · 9 行")
        XCTAssertEqual(zh.sentToAgentLabel(.en), "已用英语发送给智能体")
        let shared = try source(Self.shared)
        assertContains(shared, "BILINGUAL_COLLAPSE_LINES = \(BilingualEnglish.collapseLines);", in: Self.shared)
        assertContains(shared, "BILINGUAL_LINE_CHARS = \(BilingualEnglish.lineChars);", in: Self.shared)
    }

    /// A held message's failed line ends in the web's order: Retry, Send as written, then Cancel
    /// where the message can be withdrawn.
    func testTheHeldMessagesFailedLineIsTheWebs() throws {
        let web = try source(Self.parts)
        assertContains(web, "<FootAction label={COPY.sendAsWritten} "
            + "onPress={actions && turnId ? () => actions.sendAsWritten(turnId) : undefined} /> "
            + "{cancelTurn && turnId && actions?.canCancelTurn?.(turnId) && ( <> <Sep /> "
            + "<FootAction label={COPY.cancel} onPress={() => cancelTurn(turnId)} /> </> )}", in: Self.parts)
        let held = TurnTranslation(state: .failed, from: .zhHans, original: "x")
        let presses = SessionTranslation.userFoot(held, flipped: false, cancellable: true).compactMap { part -> String? in
            if case .action(let label, _) = part { return label }
            return nil
        }
        XCTAssertEqual(presses, ["Retry", "Send as written", "Cancel"])
    }

    /// The owner cards (board 04-owner-cards.html) draw two lines: the whole-card flip and an answer
    /// the server refused untranslated. iOS/macOS builds each as parts its foot view joins with "·";
    /// the web writes them in TranslationParts.tsx with a `<Sep />` between. Same words, same order.
    func testTheOwnerCardLinesAreTheWebs() throws {
        func line(_ parts: [SessionTranslation.FootPart]) -> String {
            parts.map { part -> String in
                switch part {
                case .text(let w), .chip(let w), .action(let w, _): return w
                }
            }.joined(separator: " · ")
        }
        XCTAssertEqual(line(OwnerCardTranslations.foot(translates: true, showOriginal: false)), "Translated · Show original")
        XCTAssertEqual(line(OwnerCardTranslations.foot(translates: true, showOriginal: true)), "Original · Show translation")
        XCTAssertEqual(line(OwnerCardTranslations.refusedFoot), "Couldn't translate, so it wasn't sent · Retry · Send as written")
        XCTAssertTrue(OwnerCardTranslations.foot(translates: false, showOriginal: false).isEmpty)

        let web = try source(Self.parts)
        assertContains(web, #"const Sep = () => <span className="chat-translate-sep">·</span>;"#, in: Self.parts)
        assertContains(web, "<span>{flipped ? COPY.original : COPY.translated}</span> <Sep /> "
            + #"<button type="button" className="chat-translate-action" onClick={onFlip}> "#
            + "{flipped ? COPY.showTranslation : COPY.showOriginal} </button>", in: Self.parts)
        // The first sentence names why (failure policy B, frame 5); with no reason it is the generic line above,
        // which translationFailureLines.spec.ts and TranslationFailureLinesParityTests hold to the same fixture.
        assertContains(web, "<span>{translationFailureSentence('answer', failureReason, httpStatus, t)}</span> <Sep /> "
            + "<FootAction label={COPY.retry} onPress={onRetry} /> "
            + "<Sep /> <FootAction label={COPY.sendAsWritten} onPress={onSendAsWritten} />", in: Self.parts)
        // Every web owner card draws the flip from useOwnerCardTranslation/useOwnerCardFlip, and the
        // ones whose answer can be refused draw it with RefusedAnswerFoot/RefusedSendBack.
        for (card, refuses) in Self.webOwnerCards {
            let text = try source(card)
            XCTAssertTrue(text.contains("useOwnerCardTranslation(") || text.contains("useOwnerCardFlip("),
                          "\(card) draws its flip from useOwnerCardTranslation or useOwnerCardFlip")
            if refuses {
                XCTAssertTrue(text.contains("<RefusedAnswerFoot") || text.contains("<RefusedSendBack"),
                              "\(card) draws a refused answer with RefusedAnswerFoot or RefusedSendBack")
            }
        }
    }

    private static let parts = "src/web/src/components/TranslationParts.tsx"
    private static let webOwnerCards: [(String, Bool)] = [
        ("src/web/src/components/CoordinatorQuestionCard.tsx", true),
        ("src/web/src/components/OwnerRequestCard.tsx", true),
        ("src/web/src/components/ProjectSettlementCard.tsx", true),
        ("src/web/src/components/OwnerConfirmationCard.tsx", true),
        ("src/web/src/components/EvidenceDecisionCard.tsx", false),
        ("src/web/src/components/CriteriaDecisionCard.tsx", false),
        ("src/web/src/components/CrossingDecisionCard.tsx", false),
        ("src/web/src/components/StartProjectCard.tsx", false),
    ]

    /// The composer tag is the same catalog key on both: `sessions.translationTag` over each language's
    /// short name, as `TranslationLanguage.tag(to:)` builds it.
    func testTheComposerTagIsBuiltAsTheWebBuildsIt() throws {
        let web = try source(Self.lib)
        assertContains(web, "return t('sessions.translationTag', { from: translationLanguageShortName(lang, t), to: translationLanguageShortName(agentLang, t), });", in: Self.lib)
        XCTAssertEqual(TranslationLanguage.zhHans.tag(to: .en), "Chinese → English")
        XCTAssertEqual(TranslationLanguage.zhHans.tag(to: .en, l10n: OrbitL10n(.zhHans)), "中文 → 英语")
        XCTAssertEqual(TranslationLanguage.de.tag(to: .ja, unavailable: true, l10n: OrbitL10n(.zhHans)), "德语 → 日语 · 暂不可用，消息将等待发送")
    }
}
