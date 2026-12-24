import Foundation
import XCTest
@testable import OrbitKit

/// The wire between a retry and the send path it goes through.
///
/// The retry of the last user turn rides `ConsoleModel.send` for that path's gating, queueing and
/// failure handling — but it has to reach it as the message itself, never by being typed into the
/// composer first: on the native clients the composer sits on screen in front of the reader, so a
/// retry that goes through it is the message flashing through the input field on its way out (and
/// any draft already in there having to be moved aside and put back). Web has no such step — its
/// card calls the send mutation with the text directly.
///
/// No compiler here checks any of that: SwiftUI does not exist on Linux, and `ConsoleModel.swift`
/// is compiled only by the macOS and iOS jobs. So it is asserted over the source, the way
/// `EvidenceDecisionWiringTests` does, and each assertion is written so that PUTTING THE TEXT BACK
/// INTO THE COMPOSER is what turns it red.
final class RetrySendWiringTests: XCTestCase {

    private enum WiringError: Error, CustomStringConvertible {
        case missing(String)
        var description: String {
            switch self {
            case .missing(let what):
                return "\(what) was not found above this test. If it moved, move this check with "
                    + "it rather than deleting it: it is the only gate on Linux that sees whether a "
                    + "retry still reaches the send path without going through the composer."
            }
        }
    }

    private static let consolePath = "src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift"
    private static let cardPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/AutoRetryCard.swift"

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw WiringError.missing(relative)
    }

    /// One stretch of a file — from a marker to the next occurrence of another — so a match
    /// somewhere else cannot answer for the part being asserted about. (A bare `contains` over a
    /// whole file is how a scan like this goes falsely green.)
    private func section(_ source: String, from: String, to: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw WiringError.missing("\(from) … \(to)")
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    /// The retry hands its message over instead of typing it in.
    func testTheRetryHandsItsMessageToTheSendPath() throws {
        let retry = try section(try source(Self.consolePath),
                                from: "func retryLastMessage() async {",
                                to: "// MARK: auto-retry")
        XCTAssertTrue(retry.contains("await send(overrideText:"),
                      "the last user message goes to the send path as the message")
        XCTAssertFalse(retry.contains("composerText ="),
                       "and never into the composer: text landing in the input field before it is "
                           + "sent is the bug this test exists for")
    }

    /// …and the send path leaves the composer alone for a message it was handed that way.
    func testAnOverrideSendNeitherReadsNorClearsTheComposer() throws {
        let send = try sendBody()
        XCTAssertTrue(send.contains("ComposerLogic.parseShell(overrideText ?? composerText)"),
                      "an override send parses what it was handed, not what the composer holds")
        for line in send.split(separator: "\n") where line.contains("composerText = \"\"") {
            XCTAssertTrue(line.contains("fromComposer"),
                          "unguarded clear in send() — a retry would take the reader's draft with "
                              + "it: \(line.trimmingCharacters(in: .whitespaces))")
        }
        XCTAssertTrue(send.contains("let draft = overrideText ?? composerText"),
                      "a send that fails hands back what it consumed, which for a retry is the "
                          + "retried text rather than whatever the composer was holding")
    }

    /// A limit that killed a turn nobody sent has nothing of anybody's to re-send, and the press
    /// sends the platform's continue instead: the sentence the card quotes under the button, handed
    /// to the same send as anything typed — which is what carries the composer's provider pick and
    /// the ordinary failure handling with it. Written so that routing it through the composer, or
    /// sending nothing at all, turns one of these red.
    func testAContinuePressSendsThePlatformsSentenceThroughTheSameSend() throws {
        let retry = try section(try source(Self.consolePath),
                                from: "func retryLastMessage() async {",
                                to: "switch RetryRoute.of(")
        XCTAssertTrue(retry.contains("serverNothingToResend"),
                      "the continue is not decided from the server's own answer, which is what knows "
                          + "there is nothing to re-send")
        XCTAssertTrue(retry.contains("await send(overrideText: AutoRetryLogic.continueMessage,"),
                      "the continue no longer goes to the send path as the message itself")
        XCTAssertTrue(retry.contains("overrideAttachments: []"),
                      "a continue carries no files — there is no bubble whose attachments they would be")
        XCTAssertTrue(retry.contains("retryInFlight = true"),
                      "the press is not in flight like any other retry: a second tap is a second turn")
        XCTAssertFalse(retry.contains("composerText ="),
                       "the continue landed in the composer — the text flashing through the input "
                           + "field on its way out is the bug this file exists for")
    }

    /// A card that would press into the server's own re-send may not promise from the window.
    ///
    /// The window cannot see turn attribution, or whether a message was already answered — so a card
    /// quoting a bubble that is another session's (or the absent words of a run) had its press
    /// answered with "this session has no message for a retry to re-send" (2026-10-07, session
    /// 34b78GE7Ud2aXWq8H1JsU: a weekly limit killed a turn nobody sent, and the chooser refuses to
    /// walk past it). So the client asks whenever the window holds nothing of the READER's, and
    /// renders the server's answer — words, nothing, or `nothingToResend`, which is the Continue
    /// card. Written so that promising from the window again turns one of these red.
    func testTheCardAsksTheServerUnlessTheWindowHoldsTheReadersOwnWords() throws {
        let console = try source(Self.consolePath)
        let accessor = try section(console, from: "var retryWordsAreTheReaders: Bool {",
                                   to: "/// What a retry sends")
        XCTAssertTrue(accessor.contains("!lastUserMessageText.isEmpty && lastUserMessage.sessionMessage == nil"),
                      "whose words the window holds is not read off the window alone")
        XCTAssertTrue(accessor.contains("lastUserMessage.externalSender == nil"),
                      "an outsider's words in the window would go out through the owner's own send")
        XCTAssertTrue(accessor.contains("!state.failureFollowsAnsweredMessage"),
                      "a failure after the latest bubble's turn_end must defer to the server's chooser")
        let text = try section(console, from: "var retryMessageText: String {",
                               to: "func refreshRetryText")
        XCTAssertTrue(text.contains("retryWordsAreTheReaders ? lastUserMessageText : serverRetryText"),
                      "what a retry sends no longer prefers the server's answer when the window's "
                          + "words are somebody else's")
        let fetch = try section(console, from: "func refreshRetryText() async {",
                                to: "func retryLastMessage")
        XCTAssertTrue(fetch.contains("guard !retryWordsAreTheReaders"),
                      "the ask is not gated on the window's words being the reader's: a card is "
                          + "promising again from its own window")
        let card = try source(Self.cardPath)
        XCTAssertTrue(card.contains("nothingToResend: console.retryContinues"),
                      "the continue state is not the server's answer AND the window's — a frozen "
                          + "answer from an earlier look would claim words the reader can send")
    }

    /// The card names the provider whose outage it is — the SESSION's, never the composer's pending
    /// pick. Choosing another provider for the next turn is exactly what a person does when a quota
    /// is spent, and it renamed an outage that had already happened: a card about claude's spent
    /// 5-hour window read as deepseek's, because the pick rewrites the same field the card read.
    func testTheCardNamesTheSessionsProviderNotTheComposersPick() throws {
        let card = try source(Self.cardPath)
        XCTAssertTrue(card.contains("provider: console.outageProvider"),
                      "the card stopped asking for the session's own provider")
        XCTAssertFalse(card.contains("provider: console.provider"),
                       "the card is reading the field the composer's pending pick rewrites")
        let accessor = try section(try source(Self.consolePath),
                                   from: "var outageProvider: String {",
                                   to: "func refreshRetryState()")
        XCTAssertTrue(accessor.contains("worktree.detail?.provider"),
                      "the session's provider is not read off the detail the server answered with")
    }

    /// The card does not decide from the window it happens to hold.
    ///
    /// `lastUserMessageText` reads the transcript this client loaded — its newest 200 events. That
    /// holds a conversation's last message and not a run's: a task session is one message followed
    /// by thousands of tool events, so the words a retry exists to re-send are at seq 1, outside
    /// the window. Reading it there is why a provider outage on a run drew a card with no Retry
    /// button at all. Each assertion below is written so that GOING BACK TO THE LOADED WINDOW as
    /// the only source is what turns it red.
    func testTheCardAsksTheServerWhenItsWindowHoldsNoMessage() throws {
        let card = try source(Self.cardPath)
        XCTAssertTrue(card.contains("console.retryMessageText"),
                      "the card reads the answer that falls back to the server's")
        XCTAssertFalse(card.contains("console.lastUserMessageText"),
                       "the loaded window is not the card's source of truth: reading it here is the "
                           + "bug this test exists for")
        XCTAssertTrue(card.contains("await console.refreshRetryText()"),
                      "and it goes and gets that answer when it appears, beside the armed retry")

        let console = try source(Self.consolePath)
        let resolved = try section(console,
                                   from: "var retryMessageText: String {",
                                   to: "func refreshRetryText")
        XCTAssertTrue(resolved.contains("retryWordsAreTheReaders ? lastUserMessageText : serverRetryText"),
                      "the reader's own words on screen win, and the server's answer stands in when "
                          + "there are none — or when what the window holds is somebody else's")
        let fetch = try section(console,
                                from: "func refreshRetryText() async {",
                                to: "func retryLastMessage")
        XCTAssertTrue(fetch.contains("api.retryMessage(sessionID: sessionID)"),
                      "asked of the door that answers with the sweep's own chooser")
        XCTAssertTrue(fetch.contains("guard !retryWordsAreTheReaders"),
                      "and asked only when the window holds nothing of the READER's — otherwise this "
                          + "is a request on every session anybody opens")
    }

    /// A retry carries the files the message was sent with.
    ///
    /// The bytes are on the server and always were — an attachment is uploaded once and the turn
    /// references it by id — so a retry has everything it needs to take the images with it. What
    /// it used to take was nothing: `carried` asked whether the send came from the composer, and a
    /// retry does not, so the person was told to find the two files again for a message the
    /// control plane was still holding whole.
    ///
    /// The old reading is what this asserts against: `carried` may no longer be decided by
    /// `fromComposer`, because that question is about where the TEXT came from and cannot answer
    /// which files belong to it.
    func testWhatARetryCarriesIsNotDecidedByWhereTheTextCameFrom() throws {
        let send = try sendBody()
        guard let carried = send.split(separator: "\n").first(where: { $0.contains("let carried") })
        else { throw WiringError.missing("`let carried` in send()") }

        XCTAssertFalse(carried.contains("fromComposer"),
                       "what a send carries is still decided by whether it came from the composer, "
                           + "which is the reading that sent a retry out with no files at all: "
                           + "\(carried.trimmingCharacters(in: .whitespaces))")
        XCTAssertTrue(send.contains("overrideAttachments ?? pendingAttachments"),
                      "a send carries what it was handed — for a retry, the attachments of the "
                          + "message being re-sent — and otherwise the composer's own chips")
    }

    /// …and the message being re-sent is where those files come from, read off the same bubble the
    /// text is read off. Attachments found any other way would re-send one message's words under
    /// another's files.
    func testTheRetryTakesTheFilesOffTheMessageItTakesTheTextOff() throws {
        let retry = try section(try source(Self.consolePath),
                                from: "func retryLastMessage() async {",
                                to: "// MARK: auto-retry")
        XCTAssertTrue(retry.contains("lastUserMessage"),
                      "the retry reads one bubble for both halves of what it re-sends")
        XCTAssertTrue(retry.contains("overrideAttachments:"),
                      "and hands that bubble's attachments to the send path beside its text")
    }

    /// The chips staged in the composer still belong to the message the reader is composing: a
    /// retry neither takes them with it nor clears them from under it. An image picked for the next
    /// message that silently left with a retry is the bug this half exists for, and carrying the
    /// re-sent turn's own files is not an excuse to stop guarding it.
    func testARetryStillLeavesTheComposersOwnChipsWhereTheyAre() throws {
        let send = try sendBody()
        // The chips go with the composer's own send, and with an armed reply's sentence built from
        // what was typed there (`takesStagedAttachments`) — never with a retry, which passes neither.
        XCTAssertTrue(send.contains("let takesChips = fromComposer || takesStagedAttachments"),
                      "send() no longer decides whose chips these are from the composer")
        let console = try source(Self.consolePath)
        let retry = try section(console, from: "func retryLastMessage() async {", to: "// MARK: auto-retry")
        XCTAssertFalse(retry.contains("takesStagedAttachments"),
                       "a retry takes the composer's staged chips with it")
        for line in send.split(separator: "\n") where line.contains("pendingAttachments =") {
            XCTAssertTrue(line.contains("takesChips"),
                          "unguarded chip clear or restore in send() — a retry would eat or double "
                              + "the attachments staged for the next message: "
                              + "\(line.trimmingCharacters(in: .whitespaces))")
        }
    }

    /// A failed send's "Couldn't send" line is taken down by the next send that goes through —
    /// on whichever door it went out, and only once the server has accepted it: cleared
    /// before the POST, a send that then failed too would have had its own line wiped with it.
    func testAnAcceptedSendTakesDownTheLineAFailedOneLeft() throws {
        let clear = "statusMessage = ComposerLogic.statusAfterAcceptedSend(statusMessage)"
        let accepted = try section(try sendBody(), from: "try await postTurn(", to: "} catch {")
        XCTAssertTrue(accepted.contains(clear), "send(): between the accepted POST and its catch")
        // "Stop and send this instead" is delivered by the same path, so the line above is its too.
        let interrupt = try section(try source(Self.consolePath),
                                    from: "func interruptAndSend() async {",
                                    to: "func cancelQueued")
        XCTAssertTrue(interrupt.contains("await deliver(clientTurnId, resuming: false)"),
                      "interruptAndSend(): its follow-up goes out through deliver()")
        XCTAssertFalse(interrupt.contains("sendFailureMessage"),
                       "interruptAndSend(): a failed follow-up is Not sent on its bubble, never a Couldn't send line")
    }

    // MARK: the sentence neither end says any more

    /// The copy fence over a sentence that was DELETED.
    ///
    /// There is no shared string table across the clients: web and Swift each hardcode their own
    /// and stay in step by convention (see `TranscriptReducerTests`' own fence, which this follows).
    /// Web used to apologise in three places — a bulk withdraw, a single withdraw, and taking back
    /// an undelivered message — that the images "weren't restored — re-add if needed", and this end
    /// never said it at all. Now that both ends carry the files back, the sentence is wrong on web
    /// and would be wrong here: it tells the reader to go and find files the message still has.
    ///
    /// Asserted as an absence on both ends, which is the only way a deleted sentence can be held:
    /// nothing else would notice one of the three being put back, or this end growing its own.
    ///
    /// Deliberately a failure and never an `XCTSkip` when the web source cannot be found — a check
    /// that quietly opts out reports green on exactly the day the thing it watches comes back.
    func testNeitherEndTellsTheReaderToFindTheFilesAgain() throws {
        let web = try source(Self.workspacePath)
        let console = try source(Self.consolePath)

        for apology in ["weren't restored", "re-add if needed"] {
            XCTAssertFalse(web.contains(apology),
                           "\(Self.workspacePath) is telling the reader to re-add files the re-send "
                               + "now carries: \(apology.debugDescription). All three of these went "
                               + "when the attachments started coming back with the message.")
            XCTAssertFalse(console.contains(apology),
                           "\(Self.consolePath) has grown web's old apology: "
                               + "\(apology.debugDescription). This end carries the files too, so "
                               + "there is nothing to apologise for.")
        }
    }

    /// The other half of the same fence: both ends put the re-sent turn's own attachment ids on the
    /// request — whether read off an echoed bubble in the window or off `GET /sessions/:id/retry-message`
    /// (for example, a first-run failure on `SessionRunStartCard` before any `user` event echoed, or
    /// a run whose `user` event scrolled out of the 200-event tail window).
    func testBothEndsReSendAMessageWithTheFilesItWasSentWith() throws {
        let web = try source(Self.workspacePath)
        let console = try source(Self.consolePath)

        XCTAssertFalse(web.contains("sendMutate({ content: retryText, images: [] })"),
                       "\(Self.workspacePath)'s card retry still sends an empty array, which is the "
                           + "behaviour this end was aligned to and the one both are leaving")
        XCTAssertFalse(web.contains("attachmentIds: retryIsTheReaders ? retry.attachmentIds : []"),
                       "\(Self.workspacePath)'s card retry still drops attachments when the words came "
                           + "from GET /sessions/:id/retry-message")
        XCTAssertTrue(web.contains("attachmentIds: retryIsTheReaders ? retry.attachmentIds : serverRetryAttachmentIds"),
                      "\(Self.workspacePath)'s retry carries the ids of the turn it re-sends — from "
                          + "the echoed bubble when in window, and from GET /retry-message otherwise")
        XCTAssertTrue(console.contains("overrideAttachments: readers ? last.attachments : serverRetryAttachments"),
                      "\(Self.consolePath)'s retry hands the send path the turn's attachments on both routes")
    }

    private static let workspacePath = "src/web/src/components/WorkspaceView.tsx"
    private static let signInPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/RunnerSignInView.swift"
    private static let runStartCardPath = "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/SessionRunStartCard.swift"
    private static let iosProject = "src/ios/project.yml"

    /// Every card that offers Retry when the window has no echoed user bubble hydrates the server's
    /// retry-message answer (words AND attachments), and `RetryMessage` decodes those attachments.
    func testServerRetryMessageCarriesAttachmentsAcrossEveryRetryCard() throws {
        let json = """
        {"text":"Move the content in the image to the help page.","attachments":[{"id":"att-1","mime":"image/png","name":"image.png"}]}
        """
        let decoded = try JSONDecoder().decode(RetryMessage.self, from: Data(json.utf8))
        XCTAssertEqual(decoded.text, "Move the content in the image to the help page.")
        XCTAssertEqual(decoded.attachments, [TurnAttachment(id: "att-1", mime: "image/png", name: "image.png")])

        let console = try source(Self.consolePath)
        let fetch = try section(console, from: "func refreshRetryText() async {", to: "func retryLastMessage")
        XCTAssertTrue(fetch.contains("serverRetryAttachments = answer?.attachments ?? []"),
                      "refreshRetryText dropped the server's retry attachments")

        let runStart = try source(Self.runStartCardPath)
        XCTAssertTrue(runStart.contains("await console.refreshRetryText()"),
                      "SessionRunStartCardView never asks for the server's retry words and attachments")

        let signIn = try source(Self.signInPath)
        let authCard = try section(signIn, from: "struct AuthErrorCardView:", to: "struct AntigravityRepairCardView:")
        XCTAssertTrue(authCard.contains("console.retryMessageText"),
                      "AuthErrorCardView still reads the window alone instead of falling back to the server")
        XCTAssertTrue(authCard.contains("await console.refreshRetryText()"),
                      "AuthErrorCardView never hydrates the server's retry message")
        XCTAssertTrue(signIn.contains("if repair == .needsKey { await console.refreshRetryText() }"),
                      "AntigravityRepairCardView never hydrates the server's retry message")
        let dshCard = try section(signIn, from: "struct DshRepairCardView:", to: "}")
        XCTAssertFalse(dshCard.isEmpty)
        XCTAssertTrue(signIn.contains("if repair.isKeyProblem { await console.refreshRetryText() }"),
                      "DshRepairCardView never hydrates the server's retry message")
    }

    // MARK: another session's message (docs/session-request-reply-contract.md §2.1, §8 criterion 15)

    /// The Retry asks `RetryRoute` whose words it re-sends — the bubble's sender, else the server's
    /// answer — and another session's go to the server, never through `send`: that would say them again
    /// in the owner's name, signed by nobody, and leave the request they were on the turn that failed.
    func testAnotherSessionsMessageIsReSentByTheServerNotThroughSend() throws {
        let console = try source(Self.consolePath)
        let retry = try section(console, from: "func retryLastMessage() async {",
                                to: "private func resendFromSession() async {")
        XCTAssertTrue(retry.contains("loadedText: readers ? last.text : \"\""),
                      "the route still reads the bubble's words from the window — but only words the "
                          + "reader's own bubble carries may be sent from here")
        XCTAssertTrue(retry.contains("serverText: serverRetryText, serverSender: serverRetrySender,"),
                      "and off the server's answer when the window holds no bubble of the reader's")
        let serverCase = try section(retry, from: "case .serverResend:", to: "case .send(")
        XCTAssertTrue(serverCase.contains("await resendFromSession()"))
        XCTAssertFalse(serverCase.contains("send(overrideText:"),
                       "another session's message went through the owner's own send")

        let resend = try section(console, from: "private func resendFromSession() async {",
                                 to: "// MARK: auto-retry")
        XCTAssertTrue(resend.contains("try await api.resendRetryMessage(sessionID: sessionID,"),
                      "the server's re-send is what the route promises")
        // …carrying what the composer has picked. Without it the button re-sends on the provider the
        // session is already on, which on 2026-10-05 made "choose the pool, press Retry" run on the
        // account the person was trying to leave.
        XCTAssertTrue(resend.contains("provider: pendingResumeProvider"),
                      "the pick the composer had was dropped on its way to the server's re-send")
        XCTAssertFalse(resend.contains("send(overrideText:"))
        XCTAssertFalse(resend.contains("postTurn("), "the re-send reached the owner's turn door")
        XCTAssertFalse(resend.contains("composerText ="), "the re-send went through the composer")

        let fetch = try section(console, from: "func refreshRetryText() async {", to: "func retryLastMessage")
        XCTAssertTrue(fetch.contains("serverRetryAttachments = answer?.attachments ?? []"),
                      "the server's answer about which files rode with the failed turn was dropped")
        XCTAssertTrue(fetch.contains("serverRetryRepliedTo = answer?.repliedTo"),
                      "the server's answer about the message a Feishu reply answers was dropped")
        XCTAssertTrue(fetch.contains("serverRetryExternalSender = answer?.externalSender"),
                      "the server's answer about who outside Orbit wrote the words was dropped")
        XCTAssertTrue(fetch.contains("serverRetrySender = answer?.sessionMessage"),
                      "the server's answer about whose the words are was dropped")
        let bubble = try section(console, from: "var lastUserMessage:", to: "var lastUserMessageText")
        XCTAssertTrue(bubble.contains("b.translation?.original ?? b.text"),
                      "an echoed translated bubble must re-send what the person typed, not the delivered English")
        XCTAssertTrue(bubble.contains("return (words, b.attachments, b.sessionMessage, b.repliedTo, b.externalSender)"),
                      "whose the words are is not read off the bubble the words are")
    }

    /// Both cards that offer Retry — the provider-failure card and the sign-in card — reach it through
    /// the one method that routes, so neither can send another session's words as the owner's.
    func testBothCardsRetryThroughTheRoutingMethod() throws {
        XCTAssertTrue(try source(Self.cardPath).contains("await console.retryLastMessage()"),
                      "the provider-failure card's Retry no longer goes through retryLastMessage")
        let signIn = try section(try source(Self.signInPath), from: "private func retry() async {", to: "}")
        XCTAssertTrue(signIn.contains("await console.retryLastMessage()"),
                      "the sign-in card's Retry no longer goes through retryLastMessage")
    }

    /// One failed message, one attempt (§2.1, §8 criterion 19).
    ///
    /// The press is remembered the moment it lands — before `send` has re-read the session's status,
    /// which is the gap a double tap falls into — and it is raised on BOTH routes: the server re-send
    /// and the client's own send. Both cards then draw the button disabled for as long as it stands,
    /// and the re-send carries no key of its own, so a second press cannot spell a second turn even if
    /// one reaches the server.
    func testARetryInFlightIsNotOfferedASecondOne() throws {
        let console = try source(Self.consolePath)
        let retry = try section(console, from: "func retryLastMessage() async {",
                                to: "private func resendFromSession() async {")
        XCTAssertTrue(retry.contains("guard !sending, !retryInFlight else { return }"),
                      "a second press is routed while the first is still on its way")
        let serverCase = try section(retry, from: "case .serverResend:", to: "case .send(")
        XCTAssertTrue(serverCase.contains("retryInFlight = true"),
                      "the server re-send leaves the button armed while it waits for an answer")
        let sendCase = try section(retry, from: "case .send(let text):", to: "await send(overrideText:")
        XCTAssertTrue(sendCase.contains("retryInFlight = true"),
                      "the owner's own re-send leaves the button armed while its send runs")

        // No key of the client's: the server derives one from the failed message (criterion 19).
        let resend = try section(console, from: "private func resendFromSession() async {",
                                 to: "// MARK: auto-retry")
        XCTAssertFalse(resend.contains("clientTurnId"),
                       "the re-send still names a key of its own, which a second press would "
                           + "spell differently")

        for (path, card) in [(Self.cardPath, "the provider-failure card"),
                             (Self.signInPath, "the sign-in card")] {
            let source = try source(path)
            XCTAssertTrue(source.contains(".disabled(console.sending || console.retryInFlight)"),
                          "\(card)'s Retry is still offered while its own press is in flight")
        }
    }

    /// A press is offered again once it has been answered, whatever it came to (§8 criterion 22).
    ///
    /// What a press over a failed message means is the server's to decide, by the failure the session is
    /// stopped on: the re-send it already queued for this failure, a new one when that re-send itself
    /// failed — even before the runner could echo it — and nothing when it went through. So the shell's
    /// whole part is to ASK again: a press that was answered, refused, or never answered at all (its
    /// response lost) must leave the button pressable, name no key a second press would spell
    /// differently, and re-read the card's retry state so the next failure draws its own Retry. Each
    /// assertion is written so that a guard against the double tap outliving the request it guards —
    /// the button held down after a failed or lost press — is what turns it red. The same source is
    /// the phone's (`testTheIOSClientCompilesTheSameRetry`).
    func testAPressThatWasAnsweredHoweverItWentCanBePressedAgain() throws {
        let console = try source(Self.consolePath)
        let retry = try section(console, from: "func retryLastMessage() async {",
                                to: "private func resendFromSession() async {")
        let serverCase = try section(retry, from: "case .serverResend:", to: "case .send(")
        let raised = try XCTUnwrap(serverCase.range(of: "retryInFlight = true"),
                                   "the server re-send no longer marks its press in flight")
        let lowered = try XCTUnwrap(serverCase.range(of: "defer { retryInFlight = false }"),
                                    "the press's in-flight mark is not lowered on every way out of it — a "
                                        + "re-send that failed, or whose answer was lost, could not be "
                                        + "pressed again")
        XCTAssertLessThan(raised.upperBound, lowered.lowerBound)

        let resend = try section(console, from: "private func resendFromSession() async {",
                                 to: "// MARK: auto-retry")
        XCTAssertTrue(resend.contains("defer { sending = false }"),
                      "the re-send's `sending` outlives a press that failed, and the card stays disabled")
        // A refusal or a lost response is caught — the press ends there — and the retry state is read
        // again after it either way, so the card draws the failure the session is stopped on now.
        let caught = try XCTUnwrap(resend.range(of: "} catch {"),
                                   "a failed re-send is not caught: the press ends in an error instead")
        let reread = try XCTUnwrap(resend.range(of: "await refreshRetryState()"),
                                   "the card's retry state is no longer read again after a press")
        XCTAssertLessThan(caught.upperBound, reread.lowerBound,
                          "the retry state is read again only after a press that went through")
        XCTAssertFalse(resend.contains("clientTurnId"),
                       "a press names a key of its own: a second one would spell it differently")
    }

    /// iOS has no copy of its own: its target compiles the macOS shell's sources in place, so the routing
    /// above is the phone's too — unless one of these files lands on its exclude list.
    func testTheIOSClientCompilesTheSameRetry() throws {
        let project = try source(Self.iosProject)
        let sources = try section(project, from: "    sources:", to: "    dependencies:")
        XCTAssertTrue(sources.contains("path: ../macos/OrbitApp/Sources/OrbitApp"),
                      "the iOS client no longer reuses the shared shell")
        for file in ["ConsoleModel.swift", "AutoRetryCard.swift", "RunnerSignInView.swift"] {
            XCTAssertFalse(sources.contains(file), "the iOS target no longer compiles \(file)")
        }
    }

    /// The sign-in card asks the server for pre-inbox failed messages / wake continues and flips to
    /// its neutral ready state once re-authentication lands.
    func testSignInCardReadsServerRetryAndUpdatesAfterReauthentication() throws {
        let raw = try section(try source(Self.signInPath),
                              from: "struct AuthErrorCardView: View {",
                              to: "struct AntigravityRepairCardView: View {")
        let uncommented = raw
            .split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
        XCTAssertFalse(uncommented.contains("console.lastUserMessageText"),
                       "AuthErrorCardView must read retryMessageText rather than the window alone")
        XCTAssertTrue(uncommented.contains("console.retryMessageText"))
        XCTAssertTrue(uncommented.contains("console.retryContinues"))
        XCTAssertTrue(uncommented.contains("await console.refreshRetryText()"))
        XCTAssertTrue(uncommented.contains("await console.refreshAuthErrorContext()"))
        XCTAssertTrue(uncommented.contains("console.isSignInFailureResolved("))
    }

    /// The sign-in card's `body` records a signed-out probe as it reads it. Observed, that write
    /// invalidated the cards reading it and spun the main thread until iOS killed the app (0x8BADF00D).
    func testRecordingASignedOutProbeDoesNotInvalidateTheCardsReadingIt() throws {
        XCTAssertTrue(try source(Self.consolePath)
            .contains("@ObservationIgnored private var sawSignedOutScopes: Set<String>"))
    }

    /// `send`'s body, from its signature to the accessor below it. Read through one helper because
    /// the signature is what this work changes, and three copies of it would each have to be
    /// rewritten to say the same thing.
    private func sendBody() throws -> String {
        let console = try source(Self.consolePath)
        guard let start = console.range(of: "func send(authoritative: RunStatus? = nil,") else {
            throw WiringError.missing("func send(authoritative:overrideText:) in \(Self.consolePath)")
        }
        guard let end = console.range(of: "var lastUserMessage",
                                      range: start.upperBound..<console.endIndex) else {
            throw WiringError.missing("the accessor below send() in \(Self.consolePath)")
        }
        return String(console[start.lowerBound..<end.lowerBound])
    }
}
