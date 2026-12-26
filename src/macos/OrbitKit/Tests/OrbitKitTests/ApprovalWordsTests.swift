import Foundation
import XCTest
@testable import OrbitKit

/// `ApprovalWords` says the card models' own words: in English exactly what each model says, in Simplified Chinese
/// words of its own from the same facts.
final class ApprovalWordsTests: XCTestCase {
    private let en = ApprovalWords(OrbitL10n(.en))
    private let zh = ApprovalWords(OrbitL10n(.zhHans))

    private func json(_ text: String) -> JSONValue {
        try! JSONDecoder().decode(JSONValue.self, from: Data(text.utf8))
    }

    /// The words equal the model's English, and the Chinese differs from it.
    private func same(_ english: String?, _ words: (ApprovalWords) -> String?, line: UInt = #line) {
        XCTAssertEqual(words(en), english, line: line)
        XCTAssertNotEqual(words(zh), english, line: line)
    }

    func testAgo() {
        for text in ["just now", "8s ago", "12m ago", "2h ago", "3h 20m ago", "4d ago", "2d 4h ago"] { same(text) { $0.ago(text) } }
        XCTAssertEqual(zh.ago("Oct 3"), "Oct 3")
    }

    func testARestructure() throws {
        for counts in [(1, 2, 1), (2, 1, 2), (0, 0, 0)] {
            let dag = try XCTUnwrap(Approvals.dagPreview(from: json("""
                {"preview":{"becomingRunnable":\(counts.0),"becomingManual":\(counts.1),"becomingBlocked":\(counts.2),
                 "edgesBefore":3,"edgesAfter":4,"ops":[{"op":"remove","taskTitle":"C","dependsOnTitle":"B","noop":false},
                 {"op":"add","taskTitle":"D","dependsOnTitle":"A","noop":true}],"cycle":null}}
                """)))
            XCTAssertEqual(en.impactLines(dag), Approvals.dagImpactLines(dag))
            XCTAssertTrue(Set(zh.impactLines(dag)).isDisjoint(with: Approvals.dagImpactLines(dag)))
            same("Restructure dependencies in this list?") { $0.title(dag) }
            same("2 changes · 3 → 4 edges") { $0.summary(dag) }
            same("3 → 4 edges") { $0.edges(dag) }
            same("C no longer waits on B") { $0.row(dag.ops[0]) }
            same("D waits on A (already so)") { $0.row(dag.ops[1]) }
        }
        let cycle = try XCTUnwrap(Approvals.dagPreview(from: json(#"{"preview":{"listTitle":"L","cycle":[{"title":"A"},{"title":"B"}]}}"#)))
        XCTAssertEqual(en.impactLines(cycle), Approvals.dagImpactLines(cycle))
    }

    func testABatch() throws {
        for tasks in [#"{"title":"a"}"#, #"{"title":"a"},{"title":"b"}"#, #"{"title":"a","ref":"a"},{"title":"b","dependsOnRefs":["a"]}"#,
                      #"{"title":"a","ref":"a"},{"title":"b","dependsOnRefs":["a"]},{"title":"c","dependsOnRefs":["a"]}"#,
                      #"{"title":"a","ref":"a"},{"title":"b"},{"title":"c","dependsOnRefs":["a"]}"#] {
            for n in [1, 2] {
                let batch = try XCTUnwrap(Approvals.batchPreview(from: json("""
                    {"preview":{"taskCount":\(n + 1),"startingNow":\(n),"blocked":\(n),"needsManualStart":\(n),"notDispatchable":\(n),
                     "internalEdges":\(n),"lists":[{"title":"L"}],"tasks":[\(tasks)]}}
                    """)))
                XCTAssertEqual(en.impactRows(batch), Approvals.batchImpactRows(batch))
                XCTAssertEqual(zh.impactRows(batch).map(\.kind), Approvals.batchImpactRows(batch).map(\.kind))
                same(Approvals.batchDetailLine(batch)) { $0.detailLine(batch) }
                same("Create \(n + 1) tasks?") { $0.title(batch) }
                same(Approvals.batchCreateAction(n)) { $0.createAction(n) }
                for level in Approvals.batchLevels(batch.tasks) {
                    same(Approvals.batchLevelName(level)) { $0.levelName(level) }
                    XCTAssertEqual(en.levelParallel(level), Approvals.batchLevelParallel(level))
                }
            }
        }
        same(Approvals.batchTaskPageTitle(1, of: 3)) { $0.taskPageTitle(1, of: 3) }
        same(Approvals.batchTaskPageTitle(1, of: nil)) { $0.taskPageTitle(1, of: nil) }
        same(Approvals.batchMore(4)) { $0.more(4) }
        for criterion in TaskJudgmentCopy.completionCriterionChip.keys {
            let detail = BatchTaskDetail(title: "", description: "", acceptanceCriteria: "", completionCriterion: criterion, labels: [])
            same(detail.judgedBy) { $0.judgedBy(detail) }
        }
    }

    func testABlockerAndTheMergeChecks() throws {
        for input in [#"{"projectTitle":"P","blocker":{"subjectTitle":"T"}}"#, #"{"blocker":{"subjectTitle":"T"}}"#] {
            let blocker = try XCTUnwrap(Approvals.blockerResolvePreview(toolName: "orbit_blocker_resolve", from: json(input)))
            same(blocker.about) { $0.about(blocker) }
            same(blocker.projectTitle.isEmpty ? "Unblock this blocker?" : "Unblock “P”?") { $0.title(blocker) }
        }
        let check = try XCTUnwrap(Approvals.mergeCheckChangePreview(
            toolName: "orbit_project_update_integration", from: json(#"{"mergeCheckCommand":"make","mergeCheckTimeoutSeconds":600}"#)))
        same(check.projectLine) { $0.projectLine(check) }
        same(check.commandLine("merge", after: false)) { $0.commandLine(check, "merge", after: false) }
        XCTAssertEqual(zh.commandLine(check, "merge", after: true), "make")
        same(check.budgetLine("merge", after: true)) { $0.budgetLine(check, "merge", after: true) }
        let skip = try XCTUnwrap(Approvals.skipMergeCheckPreview(
            toolName: "orbit_integration_skip_merge_check", from: json(#"{"projectTitle":"P"}"#)))
        same(skip.taskLine) { $0.taskLine(skip) }
        same(skip.projectLine) { $0.projectLine(skip) }
        same(skip.note) { $0.note(skip) }
    }

    func testAProviderWrite() throws {
        for tool in ["orbit_provider_create", "orbit_provider_update", "orbit_provider_delete"] {
            let provider = try XCTUnwrap(Approvals.providerWritePreview(toolName: tool, from: json("""
                {"label":"L","slug":"s","runtime":"claude","baseUrl":"https://x","apiKey":"k","defaultModel":"m","extra":"e",
                 "models":[{"value":"m","label":"M","contextWindow":65536},{"value":"n"}]}
                """)))
            same(provider.heading) { $0.heading(provider) }
            same(provider.action) { $0.action(provider) }
            same(provider.modelsCaption) { $0.modelsCaption(provider) }
            XCTAssertEqual(en.note(provider), provider.note)
            XCTAssertEqual(en.fields(provider), provider.fields)
            XCTAssertEqual(zh.fields(provider).last, provider.fields.last, "a field this card has no name for is shown as it came")
            let models = try XCTUnwrap(provider.models)
            same(models[0].detail) { $0.detail(models[0]) }
            XCTAssertEqual(zh.detail(models[1]), "")
        }
    }

    func testAToolCall() {
        for tool in ["Bash", "Edit", "MultiEdit", "Write", "Read", "NotebookEdit", "WebFetch", "WebSearch", "Grep", "Glob", "Other", nil] {
            same(ToolCallPreview.heading(toolName: tool, input: nil)) { $0.toolHeading(toolName: tool, input: nil) }
        }
        for (tool, input) in [
            ("Bash", #"{"command":"ls","timeout":90000,"run_in_background":true,"dangerouslyDisableSandbox":true}"#),
            ("Bash", #"{"command":"ls","timeout":600000}"#), ("Bash", #"{"command":"ls","timeout":5000}"#),
            ("Edit", #"{"file_path":"a","old_string":"a","new_string":"b","replace_all":true}"#),
            ("MultiEdit", #"{"file_path":"a","edits":[{"old_string":"a","new_string":"b"}]}"#),
            ("Write", #"{"file_path":"a","content":"a\nb"}"#), ("Read", #"{"file_path":"a","offset":3,"limit":4}"#),
            ("Read", #"{"file_path":"a","offset":3}"#), ("Grep", #"{"pattern":"x","path":"src"}"#),
        ] {
            let chips = ToolCallPreview.make(toolName: tool, input: json(input), translation: nil).chips
            XCTAssertFalse(chips.isEmpty, tool)
            for chip in chips { same(chip.label) { $0.chip(chip.label) } }
        }
        XCTAssertEqual(zh.chip("*.swift"), "*.swift", "a glob is the agent's own")
    }

    func testTheRecordsADecisionLeaves() {
        let at = Date(timeIntervalSince1970: 1_790_000_000)
        let seal = "sha256:0123456789abcdef"
        for (footer, words) in [
            (ReviewRecords.evidence(revision: "3", at: at), { $0.evidenceRecord(revision: "3", at: at) }),
            (ReviewRecords.ownerConfirmed(at: at, reportedAt: RelativeTime.isoString(from: at)),
             { $0.ownerConfirmedRecord(at: at, reportedAt: RelativeTime.isoString(from: at)) }),
            (ReviewRecords.started(criteria: 1, seal: seal, at: at), { $0.startedRecord(criteria: 1, seal: seal, at: at) }),
            (ReviewRecords.confirmed(criteria: 2, seal: seal, changes: "1 new", at: at),
             { $0.confirmedRecord(criteria: 2, seal: seal, changes: "1 new", at: at) }),
            (ReviewRecords.criteriaDecision(approved: true, baseSeal: seal, resultingSeal: "abc", at: at),
             { $0.criteriaRecord(approved: true, baseSeal: seal, resultingSeal: "abc", at: at) }),
            (ReviewRecords.criteriaDecision(approved: false, baseSeal: seal, resultingSeal: nil, at: at),
             { $0.criteriaRecord(approved: false, baseSeal: seal, resultingSeal: nil, at: at) }),
        ] as [(ReviewRecordFooter, (ApprovalWords) -> ReviewRecordFooter)] {
            XCTAssertEqual(words(en), footer)
            XCTAssertEqual(words(zh).mark, footer.mark)
            XCTAssertNotEqual(words(zh).line, footer.line)
            XCTAssertNotEqual(words(zh).detail, footer.detail)
        }
        let since = RelativeTime.isoString(from: at.addingTimeInterval(-7_200))
        same(CoordinatorQuestions.askedLine(since: since, now: at)) { $0.askedLine(since: since, now: at) }
    }
}
