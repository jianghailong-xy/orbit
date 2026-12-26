import Foundation
import XCTest
@testable import OrbitKit

/// The plan page, a plan document's and section's pages, the changes proposed, Redraft…, Start over… and Edit,
/// and the home's plan banner say the web's words, read every state the web reads, and send an edit in the web's
/// shape (criterion 10 revised 2026-09-28 and criterion 11, mocks 22 and 26).
///
/// Three halves, each a failure — never an `XCTSkip` — when its counterpart goes missing:
/// - the `plan` cases of `src/shared/src/wiki-docs.fixture.json`, which the web's `lib/wikiPlan.test.ts`
///   reads too: every state of the plan — no plan, queued, drafting, held (never for the daily limit), a draft
///   waiting with or without things to look at, a job that left no draft over whatever stands, changes, the
///   documents being written, held or stopped — with its banner, job card, head, gate report and documents;
///   the version menu; the two doors to a new draft; a document's and a section's pages; the changes
///   proposed and what Accept will do; an edit's request in the draft's shape;
/// - every `WikiPlanCopy` constant looked up as a declaration in the web source it mirrors;
/// - the orders of the plan page, a document's page, a section's page and a change's card.
final class WikiPlanCopyParityTests: XCTestCase {

    private static let lib = "src/web/src/lib/wikiPlan.ts"
    private static let writes = "src/web/src/lib/wikiWrites.ts"
    private static let fixturePath = "src/shared/src/wiki-docs.fixture.json"

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The plan pages are one half of a pair; if the other half "
                + "moved, move this check with it rather than deleting it."
        }
    }

    private func find(_ relative: String) throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    private func web(_ relative: String) throws -> String {
        try String(contentsOf: find(relative), encoding: .utf8)
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
    }

    private static let page = "src/web/src/components/WikiPlanPage.tsx"
    private static let activity = "src/web/src/components/WikiActivityPage.tsx"
    private static let app = "src/macos/OrbitApp/Sources/OrbitApp/"

    /// A native page's source without its comment lines, whitespace kept.
    private func native(_ file: String) throws -> String {
        try String(contentsOf: find(Self.app + file), encoding: .utf8)
            .split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    private func assertOrder(_ text: String, _ literals: [String], _ what: String, line: UInt = #line) {
        let positions = literals.map { text.range(of: $0)?.lowerBound }
        XCTAssertFalse(positions.contains(nil), "\(what): lost \(literals.filter { text.range(of: $0) == nil })", line: line)
        let found = positions.compactMap { $0 }
        XCTAssertEqual(found, found.sorted(), "\(what) is no longer in the order \(literals)", line: line)
    }

    private func assertSays(_ text: String, _ literal: String, in file: String, line: UInt = #line) {
        XCTAssertTrue(text.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    private func assertDeclares(_ text: String, _ name: String, _ fn: (OrbitL10n) -> String, in file: String, line: UInt = #line) {
        let pattern = #"(?:export )?const "# + NSRegularExpression.escapedPattern(for: name) + #" = enT\('([a-zA-Z0-9_.]+)'\)"#
        guard let re = try? NSRegularExpression(pattern: pattern),
              let m = re.firstMatch(in: text, range: NSRange(text.startIndex..., in: text)),
              let range = Range(m.range(at: 1), in: text) else {
            return XCTFail("\(name) is no longer declared via enT(...) in \(file)", line: line)
        }
        let key = String(text[range])
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(fn(en), en.t(key), "\(name) en mismatch for \(key)", line: line)
        XCTAssertEqual(fn(zh), zh.t(key), "\(name) zh-Hans mismatch for \(key)", line: line)
        XCTAssertFalse(fn(zh).isEmpty, "\(name) missing zh-Hans for \(key)", line: line)
    }

    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex), "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    // MARK: the fixture

    private struct Fixture: Decodable {
        struct Plan: Decodable {
            struct Door: Decodable {
                let about: String
                let spec: State.Spec
                let words: String
                let ready: Bool
                let boxHolds: String
                let startOver: Int?
            }

            struct State: Decodable {
                struct Spec: Decodable {
                    let confirmed: String?
                    let draft: String?
                    let proposals: Bool
                    let job: String?
                    let runnerOnline: Bool?
                }

                struct Banner: Decodable {
                    let text: String
                    let tone: String
                    let to: String
                }

                struct Shown: Decodable {
                    let version: Int
                    let status: String
                    let label: String
                    let statusLabel: String
                }

                struct JobCard: Decodable {
                    struct Link: Decodable {
                        let label: String
                        let to: String
                        let sessionId: String?
                    }

                    struct Progress: Decodable {
                        let done: Int
                        let total: Int
                        let now: String?
                    }

                    let look, title, text: String
                    let link: Link?
                    let progress: Progress?
                }

                struct Gate: Decodable {
                    struct Row: Decodable {
                        let check: String
                        let ok: Bool
                        let title: String
                        let text: String
                    }

                    struct Ref: Decodable {
                        let `where`, kind, ref, why: String
                    }

                    let passed: Bool
                    let title, line: String
                    let aside: String?
                    let rows: [Row]
                    let refKinds: [String]
                    let refs: [Ref]
                }

                struct Category: Decodable {
                    struct Doc: Decodable {
                        let slug, number, title: String
                        let protected: Bool
                        let notFound: Int
                        let notFoundLabel: String?
                        let line: String
                    }

                    let key: String
                    let number: Int
                    let title: String
                    let line: String
                    let docs: [Doc]
                }

                let spec: Spec
                let look: String?
                let pending: Int
                let banner: Banner?
                let open, build, failed: String?
                let nextVersion: Int
                let shown: Shown?
                let head: String?
                let meta: [String]?
                let jobCard: JobCard?
                let gate: Gate?
                let categories: [Category]
                let acceptConfirms: Bool
            }

            struct VersionRows: Decodable {
                struct Row: Decodable {
                    let version: Int
                    let status: String
                    let note: String
                }

                let versions: [WikiPlanVersionSummary]
                let rows: [Row]
            }

            struct DocPage: Decodable {
                struct ScopeOut: Decodable {
                    let text: String
                    let see: [String]
                }

                struct Section: Decodable {
                    struct Sources: Decodable {
                        struct Doc: Decodable {
                            let path: String
                            let section: String?
                            let found: Bool?
                        }

                        struct Code: Decodable {
                            let path: String
                            let symbols: [String]
                            let found: Bool?
                        }

                        struct Contract: Decodable {
                            let path: String
                            let found: Bool?
                        }

                        struct Sessions: Decodable {
                            let projects: [String?]
                            let time: String
                            let keywords, anchorPaths: [String]
                            let entryKinds, topics, evidence: String
                        }

                        let docs: [Doc]
                        let code: [Code]
                        let contracts: [Contract]
                        let sessions: Sessions?
                    }

                    let n: Int
                    let title, line, meta: String
                    let sources: Sources
                }

                let version: Int
                let slug, title, number: String
                let protected: Bool
                let head: [String]
                let length, protectedNote, drawsOn: String
                let scopeOut: [ScopeOut]
                let sections: [Section]
            }

            struct Change: Decodable {
                struct Row: Decodable {
                    let mark, n, title, note: String
                }

                let proposal, op, opLabel, target, title: String
                let rows: [Row]
                let renumber: String?
                let sources: [String]
                let facts: [String]
                let more: String?
                let acceptNote, acceptNoteWithDraft: String
            }

            struct Edit: Decodable {
                struct Form: Decodable {
                    struct Section: Decodable {
                        let key: String?
                        let title: String
                        let kind: WikiPlanSectionKind
                    }

                    let title, question: String
                    let audience, scopeIn: [String]
                    let length: WikiPlanRange
                    let protected: Bool
                    let sections: [Section]
                }

                struct Body: Decodable {
                    let baseVersion: Int
                    let docSlug: String
                    let doc: WikiPlanDocInput?
                    let sectionKey: String?
                    let section: WikiPlanSectionInput?
                }

                struct SectionEdit: Decodable {
                    struct Form: Decodable {
                        let title: String
                        let kind: WikiPlanSectionKind
                        let covers: String
                        let length: Int
                    }

                    let index: Int
                    let form: Form
                    let body: Body
                }

                let stored: WikiPlanDoc
                let input: WikiPlanDocInput
                let form: Form
                let body: Body
                let section: SectionEdit
            }

            let versions: [String: WikiPlanVersion]
            let doors: [Door]
            let proposals: [WikiPlanProposal]
            let jobs: [String: WikiPlanJob]
            let states: [String: State]
            let versionRows: VersionRows
            let docPages: [DocPage]
            let changes: [Change]
            let edit: Edit
        }

        struct Docs: Decodable {
            struct Directory: Decodable {
                let read: WikiDocsDirectory
            }

            let directory: Directory
        }

        let timeZone: String
        let now: String
        let docs: Docs
        let plan: Plan
    }

    private func fixture() throws -> Fixture {
        try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: find(Self.fixturePath)))
    }

    /// The fixture's raw `plan` half, for the cases that are plain lists of words.
    private func raw() throws -> [String: Any] {
        let root = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(contentsOf: find(Self.fixturePath))) as? [String: Any])
        return try XCTUnwrap(root["plan"] as? [String: Any])
    }

    private func state(_ spec: Fixture.Plan.State.Spec, _ plan: Fixture.Plan) -> WikiPlanState {
        WikiPlanState(spaceId: "sp1", confirmed: spec.confirmed.flatMap { plan.versions[$0] },
                      draft: spec.draft.flatMap { plan.versions[$0] },
                      proposals: spec.proposals ? plan.proposals : [], job: spec.job.flatMap { plan.jobs[$0] })
    }

    private func now(_ shared: Fixture) throws -> Date {
        try XCTUnwrap(RelativeTime.parse(shared.now))
    }

    // MARK: the words

    func testTheWordsAreTheFixtures() throws {
        let words = try XCTUnwrap(try raw()["words"] as? [String: Any])
        let pairs: [(String, String)] = [
            (WikiPlanCopy.title, "title"), (WikiPlanCopy.redraft, "redraft"), (WikiPlanCopy.confirm, "confirm"), (WikiPlanCopy.draft, "draft"),
            (WikiPlanCopy.open, "open"), (WikiPlanCopy.edit, "edit"), (WikiPlanCopy.accept, "accept"), (WikiPlanCopy.reject, "reject"),
            (WikiPlanCopy.cancel, "cancel"), (WikiPlanCopy.viewRun, "viewRun"), (WikiPlanCopy.setUp, "setUp"),
            (WikiPlanCopy.viewRunners, "viewRunners"), (WikiPlanCopy.none, "none"), (WikiPlanCopy.emptyTitle, "emptyTitle"),
            (WikiPlanCopy.documents, "documents"), (WikiPlanCopy.inForce, "inForce"), (WikiPlanCopy.queued, "queued"),
            (WikiPlanCopy.drafting, "drafting"), (WikiPlanCopy.held, "held"), (WikiPlanCopy.ready, "ready"), (WikiPlanCopy.passed, "passed"),
            (WikiPlanCopy.writing, "writing"), (WikiPlanCopy.writingNow, "writingNow"), (WikiPlanCopy.jobFailed, "jobFailed"),
            (WikiPlanCopy.redraftFailed, "redraftFailed"), (WikiPlanCopy.buildFailed, "buildFailed"), (WikiPlanCopy.question, "question"), (WikiPlanCopy.writtenFor, "writtenFor"),
            (WikiPlanCopy.covers, "covers"), (WikiPlanCopy.notCovered, "notCovered"), (WikiPlanCopy.length, "length"),
            (WikiPlanCopy.protected, "protected"), (WikiPlanCopy.drawsOn, "drawsOn"), (WikiPlanCopy.sections, "sections"),
            (WikiPlanCopy.sourceDocs, "sourceDocs"), (WikiPlanCopy.sourceCode, "sourceCode"), (WikiPlanCopy.sourceContracts, "sourceContracts"),
            (WikiPlanCopy.sourceSessions, "sourceSessions"), (WikiPlanCopy.sessionProjects, "sessionProjects"),
            (WikiPlanCopy.sessionTime, "sessionTime"), (WikiPlanCopy.sessionKeywords, "sessionKeywords"),
            (WikiPlanCopy.sessionAnchors, "sessionAnchors"), (WikiPlanCopy.sessionKinds, "sessionKinds"),
            (WikiPlanCopy.sessionTopics, "sessionTopics"), (WikiPlanCopy.sessionEvidence, "sessionEvidence"), (WikiPlanCopy.found, "found"),
            (WikiPlanCopy.notFound, "notFound"), (WikiPlanCopy.changes, "changes"), (WikiPlanCopy.proposedBy, "proposedBy"),
            (WikiPlanCopy.why, "why"), (WikiPlanCopy.change, "change"), (WikiPlanCopy.sources, "sources"), (WikiPlanCopy.from, "from"),
            (WikiPlanCopy.check, "check"), (WikiPlanCopy.changeRejected, "changeRejected"), (WikiPlanCopy.redraftAsked, "redraftAsked"),
            (WikiPlanCopy.redraftAlready, "redraftAlready"), (WikiPlanCopy.acceptRefused, "acceptRefused"),
            (WikiPlanCopy.redraftTitle, "redraftTitle"), (WikiPlanCopy.redraftGo, "redraftGo"),
            (WikiPlanCopy.redraftPlaceholder, "redraftPlaceholder"), (WikiPlanCopy.startOver, "startOver"),
            (WikiPlanCopy.startOverTitle, "startOverTitle"), (WikiPlanCopy.startOverGo, "startOverGo"), (WikiPlanCopy.editTitleField, "editTitleField"),
            (WikiPlanCopy.editKind, "editKind"), (WikiPlanCopy.protectedSwitch, "protectedSwitch"), (WikiPlanCopy.addSection, "addSection"),
            (WikiPlanCopy.saveDraft, "saveDraft"), (WikiPlanCopy.protectedNote, "protectedNote"),
            (WikiPlanCopy.notProtectedNote, "notProtectedNote"),
        ]
        for (ours, key) in pairs { XCTAssertEqual(ours, words[key] as? String, key) }
        XCTAssertEqual(WikiPlanCopy.refsShownPhone, words["refsShownPhone"] as? Int)
        XCTAssertEqual(WikiPlanCopy.factsShown, words["factsShown"] as? Int)
        XCTAssertEqual(WikiPlanCopy.newSectionLength, words["newSectionLength"] as? Int)
        let statuses = try XCTUnwrap(words["statusLabels"] as? [String: String])
        for status in [WikiPlanLogic.ShownStatus.draft, .confirmed, .superseded] {
            XCTAssertEqual(status.label, statuses[status.rawValue], status.rawValue)
        }
        let ops = try XCTUnwrap(words["opLabels"] as? [String: String])
        for op in [WikiPlanLogic.ChangeOp.addSection, .removeSection, .addDocument, .changeDocument] {
            XCTAssertEqual(op.label, ops[op.rawValue], op.rawValue)
        }
        let titles = try XCTUnwrap(words["gateTitles"] as? [String: String])
        for check in WikiPlanGateCheck.allCases where check != .unknown {
            XCTAssertEqual(WikiPlanLogic.gateTitle(check), titles[check.rawValue], check.rawValue)
        }
        XCTAssertEqual(WikiPlanLogic.gateOrder.map(\.rawValue), words["gateOrder"] as? [String])
        let held = try XCTUnwrap(words["heldText"] as? [String: String])
        let buildHeld = try XCTUnwrap(words["buildHeldText"] as? [String: String])
        XCTAssertEqual(Set(held.keys), Set(WikiPlanLogic.Held.allCases.map(\.rawValue)), "the reasons a job is held are the web's three")
        for reason in WikiPlanLogic.Held.allCases {
            XCTAssertEqual(WikiPlanLogic.heldText(reason), held[reason.rawValue], reason.rawValue)
            XCTAssertEqual(WikiPlanLogic.buildHeldText(reason), buildHeld[reason.rawValue], reason.rawValue)
        }
        // Owner's call 2026-09-29: a job is never held for the daily limit.
        let said = (Array(held.values) + Array(buildHeld.values)).joined(separator: " ").lowercased()
        XCTAssertFalse(said.contains("daily") || said.contains("limit"))
    }

    func testTheCountsAreTheFixtures() throws {
        let counts = try XCTUnwrap(try raw()["counts"] as? [String: [[String: Any]]])
        func rows(_ key: String) throws -> [[String: Any]] { try XCTUnwrap(counts[key], key) }
        for row in try rows("chars") {
            let length = try XCTUnwrap(row["length"] as? [String: Int])
            XCTAssertEqual(WikiPlanCopy.chars(WikiPlanRange(min: length["min"]!, max: length["max"]!)), row["says"] as? String)
        }
        for row in try rows("sectionChars") { XCTAssertEqual(WikiPlanCopy.sectionChars(row["n"] as! Int), row["says"] as? String) }
        for row in try rows("notFound") { XCTAssertEqual(WikiPlanCopy.notFoundCount(row["n"] as! Int), row["says"] as? String) }
        for row in try rows("changesCount") { XCTAssertEqual(WikiPlanCopy.changeCount(row["n"] as! Int), row["says"] as? String) }
        for row in try rows("time") {
            XCTAssertEqual(WikiPlanCopy.time(since: row["since"] as? String, until: row["until"] as? String), row["says"] as? String)
        }
        // The sentences that name the drafter — the empty plan's and Redraft…'s — are the server-execution fixture's
        // (`WikiServerExecutionCopyParityTests`).
        for row in try rows("protectedKept") { XCTAssertEqual(WikiPlanCopy.protectedKept(row["numbers"] as! [String]), row["says"] as? String) }
        for row in try rows("saveNote") { XCTAssertEqual(WikiPlanCopy.saveNote(row["n"] as! Int), row["says"] as? String) }
        for row in try rows("editTitle") { XCTAssertEqual(WikiPlanCopy.editTitle(row["number"] as! String), row["says"] as? String) }
        for row in try rows("confirmed") { XCTAssertEqual(WikiPlanCopy.confirmed(row["n"] as! Int), row["says"] as? String) }
        for row in try rows("changeAdded") { XCTAssertEqual(WikiPlanCopy.changeAdded(row["n"] as! Int), row["says"] as? String) }
        for row in try rows("draftSaved") { XCTAssertEqual(WikiPlanCopy.draftSaved(row["n"] as! Int), row["says"] as? String) }
        for row in try rows("andMore") { XCTAssertEqual(WikiPlanCopy.andMore(row["n"] as! Int), row["says"] as? String) }
        for row in try rows("startOverText") { XCTAssertEqual(WikiPlanCopy.startOverText(row["version"] as! Int), row["says"] as? String) }
    }

    /// Every constant, as the web source declares it via shared catalog keys in both en and zh-Hans.
    func testEveryWordIsDeclaredOnTheWeb() throws {
        let lib = try web(Self.lib)
        let zh = OrbitL10n(.zhHans)
        let constants: [(String, (OrbitL10n) -> String)] = [
            ("WIKI_PLAN_TITLE", WikiPlanCopy.title), ("WIKI_PLAN_REDRAFT", WikiPlanCopy.redraft), ("WIKI_PLAN_CONFIRM", WikiPlanCopy.confirm),
            ("WIKI_PLAN_DRAFT", WikiPlanCopy.draft), ("WIKI_PLAN_OPEN", WikiPlanCopy.open), ("WIKI_PLAN_EDIT", WikiPlanCopy.edit),
            ("WIKI_PLAN_ACCEPT", WikiPlanCopy.accept), ("WIKI_PLAN_REJECT", WikiPlanCopy.reject), ("WIKI_PLAN_CANCEL", WikiPlanCopy.cancel),
            ("WIKI_PLAN_VIEW_RUN", WikiPlanCopy.viewRun), ("WIKI_PLAN_SET_UP", WikiPlanCopy.setUp),
            ("WIKI_PLAN_VIEW_RUNNERS", WikiPlanCopy.viewRunners), ("WIKI_PLAN_NONE", WikiPlanCopy.none),
            ("WIKI_PLAN_EMPTY_TITLE", WikiPlanCopy.emptyTitle), ("WIKI_PLAN_DOCUMENTS", WikiPlanCopy.documents),
            ("WIKI_PLAN_DRAFTER_SERVER", WikiPlanCopy.drafterServer),
            ("WIKI_PLAN_NOTE_SERVER", WikiPlanCopy.noteServer), ("WIKI_PLAN_EMPTY_NOTE_SERVER", WikiPlanCopy.emptyNoteServer),
            ("WIKI_PLAN_IN_FORCE", WikiPlanCopy.inForce), ("WIKI_PLAN_QUEUED", WikiPlanCopy.queued), ("WIKI_PLAN_DRAFTING", WikiPlanCopy.drafting),
            ("WIKI_PLAN_HELD", WikiPlanCopy.held), ("WIKI_PLAN_READY", WikiPlanCopy.ready), ("WIKI_PLAN_PASSED", WikiPlanCopy.passed),
            ("WIKI_PLAN_WRITING", WikiPlanCopy.writing), ("WIKI_PLAN_WRITING_NOW", WikiPlanCopy.writingNow),
            ("WIKI_PLAN_JOB_FAILED", WikiPlanCopy.jobFailed), ("WIKI_PLAN_REDRAFT_FAILED", WikiPlanCopy.redraftFailed),
            ("WIKI_PLAN_BUILD_FAILED", WikiPlanCopy.buildFailed),
            ("WIKI_PLAN_QUEUED_TEXT", WikiPlanCopy.queuedText), ("WIKI_PLAN_WRITING_SOON", WikiPlanCopy.writingSoon),
            ("WIKI_PLAN_QUESTION", WikiPlanCopy.question), ("WIKI_PLAN_WRITTEN_FOR", WikiPlanCopy.writtenFor),
            ("WIKI_PLAN_COVERS", WikiPlanCopy.covers), ("WIKI_PLAN_NOT_COVERED", WikiPlanCopy.notCovered),
            ("WIKI_PLAN_LENGTH", WikiPlanCopy.length), ("WIKI_PLAN_PROTECTED", WikiPlanCopy.protected),
            ("WIKI_PLAN_DRAWS_ON", WikiPlanCopy.drawsOn), ("WIKI_PLAN_SECTIONS", WikiPlanCopy.sections),
            ("WIKI_PLAN_PROTECTED_NOTE", WikiPlanCopy.protectedNote), ("WIKI_PLAN_NOT_PROTECTED_NOTE", WikiPlanCopy.notProtectedNote),
            ("WIKI_PLAN_SOURCE_DOCS", WikiPlanCopy.sourceDocs), ("WIKI_PLAN_SOURCE_CODE", WikiPlanCopy.sourceCode),
            ("WIKI_PLAN_SOURCE_CONTRACTS", WikiPlanCopy.sourceContracts), ("WIKI_PLAN_SOURCE_SESSIONS_SHORT", WikiPlanCopy.sourceSessions),
            ("WIKI_PLAN_SESSION_PROJECTS", WikiPlanCopy.sessionProjects), ("WIKI_PLAN_SESSION_TIME", WikiPlanCopy.sessionTime),
            ("WIKI_PLAN_SESSION_KEYWORDS", WikiPlanCopy.sessionKeywords), ("WIKI_PLAN_SESSION_ANCHORS", WikiPlanCopy.sessionAnchors),
            ("WIKI_PLAN_SESSION_KINDS", WikiPlanCopy.sessionKinds), ("WIKI_PLAN_SESSION_TOPICS", WikiPlanCopy.sessionTopics),
            ("WIKI_PLAN_SESSION_EVIDENCE", WikiPlanCopy.sessionEvidence), ("WIKI_PLAN_FOUND", WikiPlanCopy.found),
            ("WIKI_PLAN_NOT_FOUND", WikiPlanCopy.notFound), ("WIKI_PLAN_CHANGES", WikiPlanCopy.changes),
            ("WIKI_PLAN_PROPOSED_BY", WikiPlanCopy.proposedBy), ("WIKI_PLAN_WHY", WikiPlanCopy.why), ("WIKI_PLAN_CHANGE", WikiPlanCopy.change),
            ("WIKI_PLAN_SOURCES", WikiPlanCopy.sources), ("WIKI_PLAN_FROM", WikiPlanCopy.from), ("WIKI_PLAN_CHECK", WikiPlanCopy.check),
            ("WIKI_PLAN_CHANGE_REJECTED", WikiPlanCopy.changeRejected), ("WIKI_PLAN_REDRAFT_ASKED", WikiPlanCopy.redraftAsked),
            ("WIKI_PLAN_REDRAFT_ALREADY", WikiPlanCopy.redraftAlready), ("WIKI_PLAN_ACCEPT_REFUSED", WikiPlanCopy.acceptRefused),
            ("WIKI_PLAN_REDRAFT_TITLE", WikiPlanCopy.redraftTitle), ("WIKI_PLAN_REDRAFT_GO", WikiPlanCopy.redraftGo),
            ("WIKI_PLAN_REDRAFT_PLACEHOLDER", WikiPlanCopy.redraftPlaceholder), ("WIKI_PLAN_START_OVER", WikiPlanCopy.startOver),
            ("WIKI_PLAN_START_OVER_TITLE", WikiPlanCopy.startOverTitle), ("WIKI_PLAN_START_OVER_GO", WikiPlanCopy.startOverGo),
            ("WIKI_PLAN_EDIT_TITLE_FIELD", WikiPlanCopy.editTitleField),
            ("WIKI_PLAN_EDIT_KIND", WikiPlanCopy.editKind), ("WIKI_PLAN_PROTECTED_SWITCH", WikiPlanCopy.protectedSwitch),
            ("WIKI_PLAN_ADD_SECTION", WikiPlanCopy.addSection), ("WIKI_PLAN_SAVE_DRAFT", WikiPlanCopy.saveDraft),
        ]
        for (name, fn) in constants { assertDeclares(lib, name, fn, in: Self.lib) }
        assertSays(lib, "WIKI_PLAN_REFS_SHOWN_PHONE = \(WikiPlanCopy.refsShownPhone);", in: Self.lib)
        assertSays(lib, "WIKI_PLAN_FACTS_SHOWN = \(WikiPlanCopy.factsShown);", in: Self.lib)
        assertSays(lib, "WIKI_PLAN_NEW_SECTION_LENGTH = \(WikiPlanCopy.newSectionLength);", in: Self.lib)
        // The held reasons' two tables, key by key via catalog keys.
        for (table, fn) in [("WIKI_PLAN_HELD_TEXT", { WikiPlanLogic.heldText($0, l10n: zh) }),
                            ("WIKI_PLAN_BUILD_HELD_TEXT", { WikiPlanLogic.buildHeldText($0, l10n: zh) })] {
            let body = try slice(lib, from: "export const \(table)", to: "};")
            for reason in WikiPlanLogic.Held.allCases {
                assertSays(body, "\(reason.rawValue): enT('", in: Self.lib)
                XCTAssertFalse(fn(reason).isEmpty)
            }
        }
        // Why a reference not found is listed + interpolated sentences via catalog keys.
        for key in [
            OrbitL10n.Wiki.planMissFile, OrbitL10n.Wiki.planMissDocSection,
            OrbitL10n.Wiki.planMissSymbol, OrbitL10n.Wiki.planMissContract,
            OrbitL10n.Wiki.planNotFoundCount, OrbitL10n.Wiki.planEndedNoDraft,
            OrbitL10n.Wiki.planStartOverText, OrbitL10n.Wiki.planSaveNote,
            OrbitL10n.Wiki.planConfirmed, OrbitL10n.Wiki.planChangeAdded,
            OrbitL10n.Wiki.planAcceptNoteDraft, OrbitL10n.Wiki.planAcceptNoteConfirmDoc,
            OrbitL10n.Wiki.planAcceptNoteConfirmSection,
        ] {
            assertSays(lib, "'\(key)'", in: Self.lib)
            XCTAssertNotNil(OrbitL10n.message(key, language: .zhHans), "zh-Hans missing for \(key)")
        }
        XCTAssertNotEqual(WikiPlanCopy.confirmed(2, l10n: zh), WikiPlanCopy.confirmed(2))
        // Accept with no other draft waiting: accept, then confirm the draft it made — two requests, the second
        // only once the gate passed the first. The native model does the same (`WikiModel.acceptPlanProposal`).
        let writes = try web(Self.writes)
        assertSays(writes, "const decided = await decideWikiPlanProposal(proposalId, 'accept');", in: Self.writes)
        assertSays(writes, "return { draft: decided.draft, confirmed: await confirmWikiPlan(spaceId, decided.draft.version) };", in: Self.writes)
        assertSays(lib, "wikiPlanAcceptConfirms = (state: Pick<WikiPlanState, 'draft'>): boolean => state.draft === null;", in: Self.lib)
    }

    // MARK: the readings

    /// Every state: the home's look and banner, the page's version and head, its job, its gate, its documents.
    func testEveryStateIsTheFixtures() throws {
        let shared = try fixture()
        let plan = shared.plan
        let tz = try XCTUnwrap(TimeZone(identifier: shared.timeZone))
        let now = try self.now(shared)
        XCTAssertEqual(plan.states.count, 17)
        for (name, expected) in plan.states.sorted(by: { $0.key < $1.key }) {
            let state = self.state(expected.spec, plan)
            let online = expected.spec.runnerOnline
            let look = WikiPlanLogic.look(state, runnerOnline: online)
            XCTAssertEqual(look?.rawValue, expected.look, name)
            XCTAssertEqual(WikiPlanLogic.pending(state, runnerOnline: online), expected.pending, name)
            XCTAssertEqual(WikiPlanLogic.openJob(state)?.id, expected.open, name)
            XCTAssertEqual(WikiPlanLogic.buildJob(state)?.id, expected.build, name)
            XCTAssertEqual(WikiPlanLogic.failedJob(state)?.id, expected.failed, name)
            XCTAssertEqual(WikiPlanLogic.nextVersion(state), expected.nextVersion, name)
            XCTAssertEqual(WikiPlanLogic.acceptConfirms(state), expected.acceptConfirms, name)

            let docs: (written: Int, total: Int)? = state.confirmed != nil ? (3, 5) : nil
            let banner = look.map { WikiPlanLogic.banner($0, state: state, now: now, docs: docs, runnerOnline: online) }
            XCTAssertEqual(banner.map { "\($0.text) | \($0.tone.rawValue) | \($0.to.rawValue)" },
                           expected.banner.map { "\($0.text) | \($0.tone) | \($0.to)" }, name)

            let shown = WikiPlanLogic.defaultShown(state)
            XCTAssertEqual(shown.map { "v\($0.version) \($0.status.rawValue) \(WikiPlanCopy.versionLabel($0.version)) \($0.status.label)" },
                           expected.shown.map { "v\($0.version) \($0.status) \($0.label) \($0.statusLabel)" }, name)
            let open = WikiPlanLogic.openJob(state)
            let failed = WikiPlanLogic.failedJob(state)
            let inForce = shown?.status == .confirmed && state.confirmed?.version == shown?.version
            XCTAssertEqual(shown == nil ? (open ?? failed).map { WikiPlanLogic.jobHead($0, timeZone: tz) } : nil, expected.head, name)
            XCTAssertEqual(shown.map { WikiPlanLogic.meta($0, job: open ?? state.job, docs: inForce ? docs : nil, timeZone: tz) },
                           expected.meta, name)

            let card = WikiPlanLogic.jobCard(state.job, now: now, runnerOnline: online,
                                             failed: failed.map { job -> (job: WikiPlanJob, state: WikiPlanState) in (job, state) },
                                             inForce: inForce, directory: state.confirmed != nil ? shared.docs.directory.read : nil)
            XCTAssertEqual(card.map { "\($0.look.rawValue) | \($0.title) | \($0.text)" }, expected.jobCard.map { "\($0.look) | \($0.title) | \($0.text)" }, name)
            XCTAssertEqual(card?.link.map { "\($0.label) \($0.to.rawValue) \($0.sessionId ?? "-")" },
                           expected.jobCard?.link.map { "\($0.label) \($0.to) \($0.sessionId ?? "-")" }, name)
            XCTAssertEqual(card?.progress.map { "\($0.done)/\($0.total) \($0.now ?? "-")" },
                           expected.jobCard?.progress.map { "\($0.done)/\($0.total) \($0.now ?? "-")" }, name)

            if let shown, shown.status == .draft {
                let gate = WikiPlanLogic.gate(shown, base: WikiPlanLogic.base(of: shown, in: state), job: state.job)
                let want = try XCTUnwrap(expected.gate, name)
                XCTAssertEqual([gate.passed ? "passed" : "failed", gate.title, gate.line, gate.aside ?? "-"],
                               [want.passed ? "passed" : "failed", want.title, want.line, want.aside ?? "-"], name)
                XCTAssertEqual(gate.rows.map { "\($0.check.rawValue) \($0.ok) \($0.title): \($0.text)" },
                               want.rows.map { "\($0.check) \($0.ok) \($0.title): \($0.text)" }, name)
                XCTAssertEqual(gate.refKinds, want.refKinds, name)
                XCTAssertEqual(gate.refs.map { "\($0.where_) | \($0.kind) | \($0.ref) | \($0.why)" },
                               want.refs.map { "\($0.where) | \($0.kind) | \($0.ref) | \($0.why)" }, name)
            } else {
                XCTAssertNil(expected.gate, name)
            }

            let categories = shown?.categories ?? []
            XCTAssertEqual(categories.map { "\($0.key) \($0.number) \($0.title) \(WikiPlanLogic.categoryLine($0))" },
                           expected.categories.map { "\($0.key) \($0.number) \($0.title) \($0.line)" }, name)
            for (category, want) in zip(categories, expected.categories) {
                XCTAssertEqual(category.docs.map { doc -> String in
                    let notFound = WikiPlanLogic.docMissing(shown!, doc: doc).count
                    return "\(doc.slug) \(doc.number) \(doc.title) \(doc.protected) \(notFound) \(notFound > 0 ? WikiPlanCopy.notFoundCount(notFound) : "-") \(WikiPlanLogic.docLine(doc))"
                }, want.docs.map { "\($0.slug) \($0.number) \($0.title) \($0.protected) \($0.notFound) \($0.notFoundLabel ?? "-") \($0.line)" }, name)
            }
        }
    }

    /// Redraft… and Start over…: when each can be asked, and what the box opens holding.
    func testTheTwoDoorsAreTheFixtures() throws {
        let plan = try fixture().plan
        XCTAssertFalse(plan.doors.isEmpty)
        for door in plan.doors {
            let state = self.state(door.spec, plan)
            XCTAssertEqual(WikiPlanLogic.redraftReady(state, words: door.words), door.ready, door.about)
            XCTAssertEqual(WikiPlanLogic.redraftWords(state), door.boxHolds, door.about)
            XCTAssertEqual(WikiPlanLogic.startOver(state), door.startOver, door.about)
        }
    }

    func testTheVersionMenuIsTheFixtures() throws {
        let shared = try fixture()
        let rows = shared.plan.versionRows
        let ours = WikiPlanLogic.versionRows(rows.versions, timeZone: try XCTUnwrap(TimeZone(identifier: shared.timeZone)))
        XCTAssertEqual(ours.map { "v\($0.version) \($0.status.rawValue) \($0.note)" }, rows.rows.map { "v\($0.version) \($0.status) \($0.note)" })
    }

    /// A document's and a section's pages of a draft with references not found and of the version in force.
    func testADocumentsAndASectionsPagesAreTheFixtures() throws {
        let shared = try fixture()
        let plan = shared.plan
        for expected in plan.docPages {
            let state = self.state(expected.version == 1 ? try XCTUnwrap(plan.states["inForce"]).spec : try XCTUnwrap(plan.states["draftNoted"]).spec, plan)
            let shown = try XCTUnwrap(WikiPlanLogic.defaultShown(state))
            let doc = try XCTUnwrap(shown.docs.first { $0.slug == expected.slug })
            let at = "v\(expected.version) \(expected.slug)"
            let notFound = WikiPlanLogic.docMissing(shown, doc: doc).count
            XCTAssertEqual([doc.title, doc.number, "\(doc.protected)"], [expected.title, expected.number, "\(expected.protected)"], at)
            XCTAssertEqual(["\(WikiPlanCopy.versionLabel(shown.version)) · \(shown.status.label)"] + (notFound > 0 ? [WikiPlanCopy.notFoundCount(notFound)] : [])
                            + [WikiPlanLogic.docLine(doc)], expected.head, at)
            XCTAssertEqual(WikiPlanCopy.chars(doc.length), expected.length, at)
            XCTAssertEqual(doc.protected ? WikiPlanCopy.protectedNote : WikiPlanCopy.notProtectedNote, expected.protectedNote, at)
            XCTAssertEqual(WikiPlanLogic.drawsOn(doc), expected.drawsOn, at)
            let numbers = Dictionary(shown.docs.map { ($0.slug, $0.number) }, uniquingKeysWith: { first, _ in first })
            XCTAssertEqual(doc.scopeOut.map { "\($0.text) \($0.docs.map { "→ \(numbers[$0] ?? $0)" })" },
                           expected.scopeOut.map { "\($0.text) \($0.see)" }, at)
            XCTAssertEqual(doc.sections.count, expected.sections.count, at)
            for (index, (section, want)) in zip(doc.sections, expected.sections).enumerated() {
                XCTAssertEqual([section.title, WikiPlanLogic.sectionLine(section), WikiPlanLogic.sectionMeta(shown, section: section)],
                               [want.title, want.line, want.meta], "\(at) §\(want.n)")
                XCTAssertEqual(section.sources.docs.enumerated().map { k, source in
                    "\(source.path) \(source.section ?? "-") \(WikiPlanLogic.sourceFound(shown, doc: doc, section: index, kind: "docs", at: k).map { "\($0)" } ?? "-")"
                }, want.sources.docs.map { "\($0.path) \($0.section ?? "-") \($0.found.map { "\($0)" } ?? "-")" }, "\(at) §\(want.n)")
                XCTAssertEqual(section.sources.code.enumerated().map { k, source in
                    "\(source.path) \(source.symbols) \(WikiPlanLogic.sourceFound(shown, doc: doc, section: index, kind: "code", at: k).map { "\($0)" } ?? "-")"
                }, want.sources.code.map { "\($0.path) \($0.symbols) \($0.found.map { "\($0)" } ?? "-")" }, "\(at) §\(want.n)")
                XCTAssertEqual(section.sources.contracts.enumerated().map { k, path in
                    "\(path) \(WikiPlanLogic.sourceFound(shown, doc: doc, section: index, kind: "contracts", at: k).map { "\($0)" } ?? "-")"
                }, want.sources.contracts.map { "\($0.path) \($0.found.map { "\($0)" } ?? "-")" }, "\(at) §\(want.n)")
                let sessions = section.sources.sessions
                XCTAssertEqual(sessions.map { [ $0.projects.map(\.title).joined(separator: ","),
                                                WikiPlanCopy.time(since: $0.since, until: $0.until), $0.keywords.joined(separator: ","),
                                                $0.anchorPaths.joined(separator: ","), $0.entryKinds.joined(separator: " · "),
                                                $0.topics.joined(separator: " · "), $0.evidence ] },
                               want.sources.sessions.map { [ $0.projects.map { $0 ?? "" }.joined(separator: ","), $0.time,
                                                             $0.keywords.joined(separator: ","), $0.anchorPaths.joined(separator: ","),
                                                             $0.entryKinds, $0.topics, $0.evidence ] }, "\(at) §\(want.n)")
            }
        }
    }

    func testTheChangesProposedAreTheFixtures() throws {
        let shared = try fixture()
        let plan = shared.plan
        let base = WikiPlanLogic.fromVersion(try XCTUnwrap(plan.versions["v1"]))
        let titles = ["pr9": "Codex 账号代管"]
        for expected in plan.changes {
            let proposal = try XCTUnwrap(plan.proposals.first { $0.id == expected.proposal })
            let change = WikiPlanLogic.change(proposal, base: base)
            XCTAssertEqual([change.op.rawValue, change.op.label, change.target, change.title, change.renumber ?? "-"],
                           [expected.op, expected.opLabel, expected.target, expected.title, expected.renumber ?? "-"], expected.proposal)
            XCTAssertEqual(change.rows.map { "\($0.mark.rawValue) \($0.n) \($0.title) \($0.note)" },
                           expected.rows.map { "\($0.mark) \($0.n) \($0.title) \($0.note)" }, expected.proposal)
            XCTAssertEqual(change.added.flatMap { WikiPlanLogic.sourceLines($0.sources, projectTitle: { titles[$0] }) }, expected.sources, expected.proposal)
            let facts = proposal.facts ?? []
            XCTAssertEqual(facts.prefix(WikiPlanCopy.factsShown).map(\.id), expected.facts, expected.proposal)
            XCTAssertEqual(facts.count > WikiPlanCopy.factsShown ? WikiPlanCopy.andMore(facts.count - WikiPlanCopy.factsShown) : nil, expected.more)
            XCTAssertEqual(WikiPlanLogic.acceptNote(state(try XCTUnwrap(plan.states["changes"]).spec, plan), op: change.op), expected.acceptNote)
            XCTAssertEqual(WikiPlanLogic.acceptNote(state(try XCTUnwrap(plan.states["draftReady"]).spec, plan), op: change.op), expected.acceptNoteWithDraft)
        }
    }

    /// An edit goes in the draft's shape: no ids or positions, a session condition's projects by id — the
    /// same request the web sends for the same form.
    func testAnEditIsSentInTheDraftsShape() throws {
        let edit = try fixture().plan.edit
        XCTAssertEqual(WikiPlanLogic.docInput(edit.stored), edit.input)
        let form = WikiPlanLogic.DocForm(title: edit.form.title, question: edit.form.question, audience: edit.form.audience,
                                         scopeIn: edit.form.scopeIn, length: edit.form.length, protected: edit.form.protected,
                                         sections: edit.form.sections.map { .init(key: $0.key, title: $0.title, kind: $0.kind) })
        let body = WikiPlanEditRequest(baseVersion: 2, docSlug: edit.stored.slug, doc: WikiPlanLogic.docEdit(edit.stored, form: form))
        XCTAssertEqual(body.baseVersion, edit.body.baseVersion)
        XCTAssertEqual(body.docSlug, edit.body.docSlug)
        XCTAssertEqual(body.doc, edit.body.doc)
        let section = try XCTUnwrap(edit.stored.sections?[edit.section.index])
        let sectionBody = WikiPlanLogic.sectionEditBody(version: 2, slug: edit.stored.slug, section: section,
                                                        form: (edit.section.form.title, edit.section.form.kind, edit.section.form.covers, edit.section.form.length))
        XCTAssertEqual([sectionBody.docSlug, sectionBody.sectionKey ?? "-"], [edit.section.body.docSlug, edit.section.body.sectionKey ?? "-"])
        XCTAssertEqual(sectionBody.section, edit.section.body.section)
        // What goes over the wire carries no read-back ids, and names projects by id.
        let wire = String(decoding: try JSONEncoder().encode(body), as: UTF8.self)
        XCTAssertFalse(wire.contains("\"id\"") || wire.contains("\"position\""), wire)
        XCTAssertTrue(wire.contains("\"projects\":[\"pr3\"]"), wire)
    }

    /// A refusal of the gate reads as its errors; any other failure as none.
    func testTheGatesRefusalIsReadForItsErrors() throws {
        let body = #"{"code":"WIKI_PLAN_GATE","message":"1 error","errors":[{"check":"references","path":"plan.docs[0]","message":"no such file"}]}"#
        XCTAssertEqual(WikiPlanLogic.gateErrors(APIError.http(status: 422, body: body))?.map(\.message), ["no such file"])
        XCTAssertNil(WikiPlanLogic.gateErrors(APIError.http(status: 409, body: #"{"code":"WIKI_PLAN_STALE","message":"stale"}"#)))
        XCTAssertNil(WikiPlanLogic.gateErrors(APIError.invalidResponse))
    }

    /// A failed job's draft the model wrote in a shape this build cannot read is dropped, never the plan's read with it.
    func testAMalformedFailedDraftDoesNotFailTheRead() throws {
        let json = #"{"spaceId":"sp1","confirmed":null,"draft":null,"proposals":[],"job":{"id":"j","kind":"revise","state":"failed","draft":{"categories":"nope","docs":7}}}"#
        let state = try JSONDecoder().decode(WikiPlanState.self, from: Data(json.utf8))
        XCTAssertEqual(state.job?.state, .failed)
        XCTAssertNil(state.job?.draft)
        XCTAssertNil(WikiPlanLogic.defaultShown(state))
    }

    /// A job that failed before 2026-11-02 keeps the draft it had and the gate's errors, and the page draws neither:
    /// no made-up version, one card in the job's own words. A job with no words says why there is no draft.
    func testAnOlderFailedJobIsOneCardOverNoVersion() throws {
        let json = #"""
        {"spaceId":"sp1","confirmed":null,"draft":null,"proposals":[],
         "job":{"id":"j","kind":"revise","state":"failed","error":"It didn’t pass the plan check.",
                "errors":[{"check":"docCount","path":"plan.docs","message":"the plan has 40 documents"}],
                "draft":{"categories":[{"key":"a","title":"A"}],"docs":[{"category":"a","slug":"s","title":"T","sections":[]}]}}}
        """#
        let state = try JSONDecoder().decode(WikiPlanState.self, from: Data(json.utf8))
        XCTAssertEqual(state.job?.draft?.docs.map(\.slug), ["s"])
        XCTAssertNil(WikiPlanLogic.defaultShown(state))
        let failed = try XCTUnwrap(WikiPlanLogic.failedJob(state))
        let card = WikiPlanLogic.jobCard(state.job, now: Date(), runnerOnline: true, failed: (job: failed, state: state), inForce: false, directory: nil)
        XCTAssertEqual(card?.title, WikiPlanCopy.jobFailed)
        XCTAssertEqual(card?.text, "It didn’t pass the plan check. Nothing was saved.")
        let silent = try JSONDecoder().decode(WikiPlanJob.self, from: Data(#"{"id":"j","kind":"draft","state":"failed"}"#.utf8))
        XCTAssertEqual(WikiPlanLogic.failedText(silent, state: state), "Its run ended without a draft. Nothing was saved.")
    }

    // MARK: the orders

    func testTheOrdersAreTheFixtures() throws {
        let orders = try XCTUnwrap(try raw()["orders"] as? [String: [String]])
        XCTAssertEqual(WikiPlanLogic.PageSection.allCases.map(\.rawValue), orders["page"])
        XCTAssertEqual(WikiPlanLogic.DocSection.allCases.map(\.rawValue), orders["doc"])
        XCTAssertEqual(WikiPlanLogic.SectionSection.allCases.map(\.rawValue), orders["section"])
        XCTAssertEqual(WikiPlanLogic.ChangePart.allCases.map(\.rawValue), orders["change"])
        XCTAssertEqual(WikiPlanLogic.Look.allCases.map(\.rawValue), orders["looks"])
        let lib = try web(Self.lib)
        assertSays(lib, "WIKI_PLAN_PAGE_SECTIONS = ['crumb', 'title', 'meta', 'actions', 'job', 'gate', 'changes', 'documents'] as const",
                   in: Self.lib)
        assertSays(lib, "WIKI_PLAN_DOC_SECTIONS = ['crumb', 'title', 'meta', 'fields', 'sections'] as const", in: Self.lib)
        assertSays(lib, "WIKI_PLAN_SECTION_SECTIONS = ['crumb', 'title', 'meta', 'covers', 'sources'] as const", in: Self.lib)
        assertSays(lib, "WIKI_PLAN_CHANGE_PARTS = ['head', 'title', 'why', 'change', 'sources', 'from', 'check', 'actions'] as const",
                   in: Self.lib)
    }
    // MARK: the pages, block for block

    /// The plan page: crumb, title and version, where it came from, Confirm plan and Redraft…, the job, the
    /// gate, the changes, the documents — the web page's order and the native arms.
    func testThePlanPageIsTheWebPhonesInItsOrder() throws {
        let page = try web(Self.page)
        let webPage = try slice(page, from: "function WikiPlanPage({ page, spaceId, spaceSlug }", to: "function PlanVersionMenu(")
        assertOrder(webPage, ["<div className=\"wk-art-crumbrow\">", "<h1 className=\"t-title\">{currentTranslator().t('wiki.directoryPlan')}</h1>", "<div className=\"wk-pl-meta\">",
                              "<div className=\"wk-pl-acts\">", "<PlanJobCard", "<PlanGateReport", "<PlanChanges",
                              "<PlanDocuments"], "the web plan page")
        // A stored draft can always be confirmed; a job that left no draft keeps Redraft…, and the job's head.
        assertSays(webPage, "disabled={confirm.isPending}", in: Self.page)
        assertSays(webPage, "failed: page.failed ? { job: page.failed, state: plan } : null,", in: Self.page)
        assertSays(webPage, "wikiPlanJobHead(open ?? page.failed!)", in: Self.page)
        assertOrder(webPage, ["{(shown || page.failed) && (", "{shown?.status === 'draft' && (", "{shown?.status !== 'superseded' && (",
                              "{!shown && !open && !page.failed && ("], "the web page's three outcomes")
        // Start over…: an item of the ⋯ menu after Redraft…, behind its own confirmation, sending no instructions.
        assertSays(webPage, "...(startOver !== null ? [{ key: 'start-over', label: currentTranslator().t('wiki.planStartOver'), onSelect: () => onStartOver(startOver) }] : []),",
                   in: Self.page)
        assertSays(webPage, "const draft = useWikiWrite(() => redraftWikiPlan(spaceId, null));", in: Self.page)
        assertOrder(webPage, ["title: currentTranslator().t('wiki.planStartOverTitle'),", "description: wikiPlanStartOverText(version),",
                              "confirmText: currentTranslator().t('wiki.planStartOverGo'),", "cancelText: currentTranslator().t('wiki.cancel'),",
                              "onConfirm: async () => { const answer = await draft.mutateAsync(undefined);"],
                    "the web's Start over confirmation")
        assertOrder(webPage, ["{currentTranslator().t('wiki.planRedraft')}", "<Menu items={moreItems}", "aria-label={currentTranslator().t('wiki.more')}"], "the web's ⋯ menu after Redraft…")
        let view = try native("Views/WikiPlanView.swift")
        let nativePage = try slice(view, from: "struct WikiPlanPage: View {", to: "struct WikiPlanJobCardView: View {")
        assertSays(nativePage, "ForEach(WikiPlanLogic.PageSection.allCases, id: \\.self) { section in", in: "WikiPlanView.swift")
        let arms = try slice(nativePage, from: "switch section {", to: "private var changesBase")
        assertOrder(arms, ["case .crumb:", "case .title:", "case .meta:", "case .actions:", "case .job:", "case .gate:",
                           "case .changes:", "case .documents:"], "the native plan page")
        assertOrder(arms, ["Text(WikiPlanCopy.confirm(l10n))", ".disabled(busy)", "Label(WikiPlanCopy.redraft(l10n)"], "Confirm plan, then Redraft…")
        assertSays(nativePage, "if let job = open ?? failed { return WikiPlanLogic.jobHead(job, l10n: l10n) }", in: "WikiPlanView.swift")
        assertOrder(arms, ["if shown != nil || failed != nil {", "if let shown, shown.status == .draft {", "if shown?.status != .superseded {",
                           "} else if open == nil {", "empty"], "the native page's three outcomes")
        assertSays(try native("Views/WikiDocScreens.swift"), "failed: failed.map { job -> (job: WikiPlanJob, state: WikiPlanState) in (job, state) },",
                   in: "WikiDocScreens.swift")
        assertOrder(arms, ["Label(WikiPlanCopy.redraft(l10n)", "if let version = WikiPlanLogic.startOver(state) { moreMenu(version) }"], "the ⋯ menu after Redraft…")
        assertOrder(nativePage, ["private func moreMenu(_ version: Int) -> some View {", "OrbitMenuAction(WikiPlanCopy.startOver(l10n)",
                                 "actions.startOver(version)", ".accessibilityLabel(WikiPlanCopy.more(l10n))"], "the native ⋯ menu")
        let startOver = try native("Views/WikiDocScreens.swift")
        assertSays(startOver, "startOver: { version in startingOver = version },", in: "WikiDocScreens.swift")
        assertOrder(startOver, [".alert(WikiPlanCopy.startOverTitle(l10n), isPresented:", "Button(WikiPlanCopy.cancel(l10n), role: .cancel) { startingOver = nil }",
                                "Button(WikiPlanCopy.startOverGo(l10n)) { Task { _ = await redraft(wiki, nil, failure: WikiCopy.planRedraftFailed(l10n)) } }",
                                "Text(startingOver.map({ WikiPlanCopy.startOverText($0, l10n: l10n) }) ?? \"\")"], "the native Start over confirmation")
        // The empty page: what a plan is, Draft plan, and where and how long it runs — the System model's
        // (`WIKI_PLAN_EMPTY_TEXT`, `WIKI_PLAN_EMPTY_NOTE_SERVER`, `WikiServerExecutionCopyParityTests`).
        let webEmpty = try slice(page, from: "function PlanEmpty(", to: "function PlanGateReport(")
        assertOrder(webEmpty, ["{currentTranslator().t('wiki.planEmptyTitle')}", "{currentTranslator().t('wiki.planEmptyText')}", "{currentTranslator().t('wiki.planDraft')}", "{currentTranslator().t('wiki.planEmptyNoteServer')}"],
                    "the web's empty plan")
        let nativeEmpty = try slice(nativePage, from: "private var empty: some View {", to: "private func docRow(")
        assertOrder(nativeEmpty, ["Text(WikiPlanCopy.emptyTitle(l10n))", "Text(WikiPlanCopy.emptyText(l10n))", "Text(WikiPlanCopy.draft(l10n))",
                                  "Text(WikiPlanCopy.emptyNoteServer(l10n))"],
                    "the native empty plan")
    }

    /// The job's card, the gate's report and a change's card, part by part.
    func testTheCardsAreTheWebsInTheirOrder() throws {
        let page = try web(Self.page)
        let webJob = try slice(page, from: "function PlanJobCard(", to: "function PlanEmpty(")
        assertOrder(webJob, ["<b>{card.title}</b>", "{card.text}", "{link.label}", "{currentTranslator().t('wiki.planWritingNow')} <b>{card.progress.now}</b>"], "the web job card")
        let view = try native("Views/WikiPlanView.swift")
        let nativeJob = try slice(view, from: "struct WikiPlanJobCardView: View {", to: "struct WikiPlanGateView: View {")
        assertOrder(nativeJob, ["Text(card.title)", "Text(card.text)", "Button(link.label)", "Text(WikiPlanCopy.writingNow(l10n))"], "the native job card")

        let webGate = try slice(page, from: "function PlanGateReport(", to: "function PlanChanges(")
        assertOrder(webGate, ["<b>{gate.title}</b>", "{gate.line}", "{row.title}", "{row.text}", "<span className=\"at\">{ref.where}</span>",
                              "wikiShowMore(hidden)"], "the web gate report")
        // A note is a row of its check's, so a row's place names it, and the references stand under the check's own row.
        assertSays(webGate, "const refsAt = gate.rows.findIndex((row) => row.check === 'references');", in: Self.page)
        assertSays(webGate, "{at === refsAt && gate.refs.length > 0 && (", in: Self.page)
        let nativeGate = try slice(view, from: "struct WikiPlanGateView: View {", to: "struct WikiPlanChangeCard: View {")
        assertOrder(nativeGate, ["Label(gate.title", "Text(([gate.line]", "Text(row.title)", "Text(row.text)", "Text(ref.where_)",
                                 "WikiArticleCopy.showMore(gate.refs.count - shown.count, l10n: l10n)"], "the native gate report")
        assertSays(nativeGate, "gate.rows.firstIndex { $0.check == .references }", in: "WikiPlanView.swift")
        assertSays(nativeGate, "ForEach(Array(gate.rows.enumerated()), id: \\.offset) { at, row in", in: "WikiPlanView.swift")
        assertSays(nativeGate, "if at == refsAt && !gate.refs.isEmpty { refs }", in: "WikiPlanView.swift")

        let webChange = try slice(page, from: "function PlanChangeCard(", to: "function PlanDocuments(")
        assertOrder(webChange, ["{wikiPlanOpLabel(change.op)}", "{change.title}", "{currentTranslator().t('wiki.planWhy')}", "{currentTranslator().t('wiki.planChange')}", "{currentTranslator().t('wiki.planSources')}",
                                "{currentTranslator().t('wiki.planFrom')}", "{currentTranslator().t('wiki.planCheck')}", "{currentTranslator().t('wiki.planAccept')}", "{currentTranslator().t('wiki.planEdit')}", "{currentTranslator().t('wiki.planReject')}",
                                "{wikiPlanAcceptNote(plan, change.op)}"], "the web change card")
        let nativeChange = try slice(view, from: "struct WikiPlanChangeCard: View {", to: "private func field<Content: View>")
        assertSays(nativeChange, "ForEach(WikiPlanLogic.ChangePart.allCases, id: \\.self) { part in", in: "WikiPlanView.swift")
        assertOrder(nativeChange, ["case .head:", "Text(change.op.label(l10n))", "case .title:", "Text(change.title)", "case .why:", "field(WikiPlanCopy.why(l10n))",
                                   "case .change:", "field(WikiPlanCopy.change(l10n))", "case .sources:", "field(WikiPlanCopy.sources(l10n))", "case .from:",
                                   "field(WikiPlanCopy.from(l10n))", "case .check:", "field(WikiPlanCopy.check(l10n))", "case .actions:", "Text(WikiPlanCopy.accept(l10n))",
                                   "Text(WikiPlanCopy.edit(l10n))", "Text(WikiPlanCopy.reject(l10n))", "Text(acceptNote)"], "the native change card")
    }

    /// A plan document's page and a section's page, and the Redraft and Edit sheets.
    func testTheDocumentAndSectionPagesAreTheWebsInTheirOrder() throws {
        let page = try web(Self.page)
        let webDoc = try slice(page, from: "function WikiPlanDocPage(", to: "function WikiPlanSectionPage(")
        assertOrder(webDoc, ["<PlanSubCrumb", "<h1 className=\"t-title\">", "<div className=\"wk-pl-meta\">", "<PlanDocFields",
                             "<div className=\"wk-pl-secs phone\">"], "the web plan document page")
        let webFields = try slice(page, from: "function PlanDocFields(", to: "function PlanSections(")
        assertOrder(webFields, ["{currentTranslator().t('wiki.docQuestion')}", "{currentTranslator().t('wiki.docWrittenFor')}", "{currentTranslator().t('wiki.docCovers')}", "{currentTranslator().t('wiki.docNotCovered')}", "{currentTranslator().t('wiki.planLength')}",
                                "{currentTranslator().t('wiki.planProtected')}", "{currentTranslator().t('wiki.planDrawsOn')}"], "the web document fields")
        let webSection = try slice(page, from: "function WikiPlanSectionPage(", to: "function PlanRedraftModal(")
        assertOrder(webSection, ["<PlanSubCrumb", "<h1 className=\"t-title\">", "wikiPlanSectionMeta(shown, section)", "{currentTranslator().t('wiki.docCovers')}", "<PlanSources"],
                    "the web plan section page")
        let webSources = try slice(page, from: "function PlanSources(", to: "function PlanSubCrumb(")
        assertOrder(webSources, ["{currentTranslator().t('wiki.planSourceDocs')}", "{currentTranslator().t('wiki.planSourceCode')}", "{currentTranslator().t('wiki.planSourceContracts')}", "t('wiki.planSourceSessionsShort')",
                                 "{currentTranslator().t('wiki.planSessionProjects')}", "{currentTranslator().t('wiki.planSessionTime')}", "{currentTranslator().t('wiki.planSessionKeywords')}", "{currentTranslator().t('wiki.planSessionAnchors')}",
                                 "{currentTranslator().t('wiki.planSessionKinds')}", "{currentTranslator().t('wiki.planSessionTopics')}", "{currentTranslator().t('wiki.planSessionEvidence')}"], "the web section sources")

        let view = try native("Views/WikiPlanView.swift")
        let nativeDoc = try slice(view, from: "struct WikiPlanDocPage: View {", to: "struct WikiPlanSectionPage: View {")
        assertSays(nativeDoc, "ForEach(WikiPlanLogic.DocSection.allCases, id: \\.self) { section in", in: "WikiPlanView.swift")
        assertOrder(nativeDoc, ["case .crumb:", "case .title:", "case .meta:", "case .fields:", "field(WikiPlanCopy.question(l10n))",
                                "field(WikiPlanCopy.writtenFor(l10n))", "field(WikiPlanCopy.covers(l10n))", "field(WikiPlanCopy.notCovered(l10n))",
                                "field(WikiPlanCopy.length(l10n))", "field(WikiPlanCopy.protected(l10n))", "field(WikiPlanCopy.drawsOn(l10n))", "case .sections:"],
                    "the native plan document page")
        let nativeSection = try slice(view, from: "struct WikiPlanSectionPage: View {", to: "struct WikiPlanRedraftSheet: View {")
        assertSays(nativeSection, "ForEach(WikiPlanLogic.SectionSection.allCases, id: \\.self) { part in", in: "WikiPlanView.swift")
        assertOrder(nativeSection, ["case .crumb:", "case .title:", "case .meta:", "WikiPlanLogic.sectionMeta(shown, section: section, l10n: l10n)", "case .covers:",
                                    "Section(WikiPlanCopy.covers(l10n))", "case .sources:", "Section(WikiPlanCopy.sourceDocs(l10n))", "Section(WikiPlanCopy.sourceCode(l10n))",
                                    "Section(WikiPlanCopy.sourceContracts(l10n))", "Section(WikiPlanCopy.sourceSessions(l10n))",
                                    "condition(WikiPlanCopy.sessionProjects(l10n))", "condition(WikiPlanCopy.sessionTime(l10n))",
                                    "condition(WikiPlanCopy.sessionKeywords(l10n))", "condition(WikiPlanCopy.sessionAnchors(l10n))",
                                    "condition(WikiPlanCopy.sessionKinds(l10n))", "condition(WikiPlanCopy.sessionTopics(l10n))",
                                    "condition(WikiPlanCopy.sessionEvidence(l10n))"], "the native plan section page")

        // Redraft…: the note, the owner's words, the protected documents kept, Cancel and Redraft.
        let webRedraft = try slice(page, from: "function PlanRedraftModal(", to: "const KIND_OPTIONS")
        for literal in ["{currentTranslator().t('wiki.planRedraftGo')}", "{wikiPlanRedraftNote(newest ?", "placeholder={currentTranslator().t('wiki.planRedraftPlaceholder')}",
                        "{wikiPlanProtectedKept(protectedDocs)}", "{currentTranslator().t('wiki.planRedraftTitle')}",
                        "useState(() => wikiPlanRedraftWords(plan))", "disabled={!wikiPlanRedraftReady(plan, words)}"] {
            assertSays(webRedraft, literal, in: Self.page)
        }
        let nativeRedraft = try slice(view, from: "struct WikiPlanRedraftSheet: View {", to: "struct WikiPlanEditSheet: View {")
        for literal in ["TextEditor(text: $words)", "Text(WikiPlanCopy.redraftPlaceholder(l10n))", "Text(WikiPlanCopy.protectedKept(protectedDocs, l10n: l10n))",
                        ".navigationTitle(WikiPlanCopy.redraftTitle(l10n))", "Button(WikiPlanCopy.cancel(l10n))", "Button(WikiPlanCopy.redraftGo(l10n))",
                        "_words = State(initialValue: WikiPlanLogic.redraftWords(state))",
                        ".disabled(sending || !WikiPlanLogic.redraftReady(state, words: words))"] {
            assertSays(nativeRedraft, literal, in: "WikiPlanView.swift")
        }
        let screens = try native("Views/WikiDocScreens.swift")
        // The dialog's sentence, from the newest version: its drafter is the System model.
        assertSays(screens, "WikiPlanCopy.redraftNote(from: newest.map", in: "WikiDocScreens.swift")
        // Edit: title, question, length, protected, the sections with Add section, and Save draft.
        let webEdit = try slice(page, from: "function PlanEditDrawer(", to: "function PlanSectionEditModal(")
        assertOrder(webEdit, ["{currentTranslator().t('wiki.planEditTitleField')}", "{currentTranslator().t('wiki.docQuestion')}", "{currentTranslator().t('wiki.planLength')}", "{currentTranslator().t('wiki.planProtected')}", "{currentTranslator().t('wiki.planSections')}",
                              "{currentTranslator().t('wiki.planAddSection')}"], "the web edit drawer")
        assertSays(webEdit, "wikiPlanDocEdit(doc.stored!, form)", in: Self.page)
        let nativeEdit = try slice(view, from: "struct WikiPlanEditSheet: View {", to: "struct WikiPlanSectionEditSheet: View {")
        assertOrder(nativeEdit, ["LabeledContent(WikiPlanCopy.editTitleField(l10n))", "Text(WikiPlanCopy.question(l10n))", "Text(WikiPlanCopy.length(l10n))",
                                 "Text(WikiPlanCopy.protected(l10n))", "Label(WikiPlanCopy.addSection(l10n)", "Text(WikiPlanCopy.sections(l10n))",
                                 "Text(WikiPlanCopy.saveNote(nextVersion, l10n: l10n))", "Button(WikiPlanCopy.saveDraft(l10n))"], "the native edit sheet")
        assertSays(nativeEdit, "WikiPlanLogic.docEdit(stored, form: form)", in: "WikiPlanView.swift")
    }

    /// The plan's banners, second under Review's at both ends — on Activity now (design §12.3.2), the
    /// desktop's Review and Plan cards after them — and the plan's changes handled only on the plan page.
    func testThePlanBannerIsTheHomesSecond() throws {
        let activity = try web(Self.activity)
        assertOrder(activity, ["<Link className=\"wk-banner\" to={`${wikiSpacePath(space.slug)}/review`}", "<WikiPlanBanners space={space} />",
                               "<div className=\"wk-act-cards\">", "<ReviewCard space={space}", "<WikiPlanCard space={space} />"],
                    "the web's Activity")
        XCTAssertEqual(Array(WikiLogic.ActivityBand.allCases.prefix(3)), [.status, .reviewBanner, .planBanners],
                       "the native Activity's banners: Review's, then the plan's")
        let view = try native("Views/WikiActivityView.swift")
        let page = try slice(view, from: "struct WikiActivityPage: View {", to: "private struct WikiActivityBannerRow: View {")
        assertOrder(page, ["case .reviewBanner, .planBanners:", "ForEach(banners.filter { $0.band == band }) { banner in",
                           "WikiActivityBannerRow(banner: banner) { actions.openBanner(banner) }"], "the native Activity's banners")
        assertSays(view, "if case .settings = to { model.push(.wikiSettings) } else { model.push(.wikiPlan(version: nil)) }",
                   in: "WikiActivityView.swift")
    }

    /// Accept: with no other draft waiting, accept and then confirm the draft it made — two requests, the
    /// second only once the gate passed the first — on the owner's door, never an agent's.
    func testAcceptIsTwoRequestsOnTheOwnersDoor() throws {
        let model = try native("WikiModel.swift")
        let accept = try slice(model, from: "func acceptPlanProposal(", to: "private func planWrite(")
        assertOrder(accept, ["api.decideWikiPlanProposal(id, WikiPlanDecideRequest(action: .accept))",
                             "if let errors = WikiPlanLogic.gateErrors(error) { return (.refused(errors), false) }", "guard confirm else {",
                             "api.confirmWikiPlan(spaceID: space.id, version: draft.version)"], "the native acceptance")
        let screens = try native("Views/WikiDocScreens.swift")
        assertSays(screens, "confirm: WikiPlanLogic.acceptConfirms(state) && !edit", in: "WikiDocScreens.swift")
        // Every plan request is the user door's (`/api/wiki/...`, a JWT), none the runner door's.
        let client = try String(contentsOf: find("src/macos/OrbitKit/Sources/OrbitKit/Net/APIClient.swift"), encoding: .utf8)
        let plan = try slice(client, from: "// MARK: wiki documents and the plan", to: "/// Control-plane–configured model providers")
        for path in ["\"wiki/spaces/\\(spaceID)/plan\"", "\"wiki/spaces/\\(spaceID)/plan/redraft\"", "\"wiki/plan-proposals/\\(id)/decide\"",
                     "\"wiki/spaces/\\(spaceID)/plan/edits\"", "\"wiki/spaces/\\(spaceID)/docs/\\(slug)\""] {
            assertSays(plan, path, in: "APIClient.swift")
        }
        XCTAssertFalse(plan.contains("runner/"), "a plan read or write went to the runner door")
    }
}
