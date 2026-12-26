import XCTest
@testable import OrbitKit

/// The wiki search's document sections: decoded as the contract's `docs.reads.search` sends them, listed before the
/// entries, and said in the web palette's words.
final class WikiSearchLogicTests: XCTestCase {
    private func answer(_ sections: Int, total: Int? = nil, entries: Int = 1) throws -> WikiSearchResponse {
        let docs: [String: Any] = [
            "searched": true, "total": total ?? sections, "words": ["lease", "expiry"],
            "hits": (0..<sections).map { i in
                ["spaceSlug": "orbit", "docSlug": "runtime", "docTitle": "Session runtime", "sectionKey": "s\(i)",
                 "sectionTitle": "Part \(i)", "snippet": (i == 0 ? NSNull() : "The lease ends at expiry." as Any)] as [String: Any]
            },
        ]
        let hits = (0..<entries).map { ["id": "e\($0)", "title": "Entry \($0)"] }
        return try decode(["q": "lease expiry", "hits": hits, "docs": docs])
    }

    private func decode(_ json: [String: Any]) throws -> WikiSearchResponse {
        try JSONDecoder().decode(WikiSearchResponse.self, from: JSONSerialization.data(withJSONObject: json))
    }

    func testTheFirstFiveSectionsThenTheRestInPlace() throws {
        let found = try answer(12)
        let first = WikiSearchLogic.docRows(found, all: false)
        XCTAssertEqual(first.map(\.id), (0..<5).map { "doc:runtime#s\($0)" } + ["more"])
        XCTAssertEqual(first.last, .more(sent: 12, total: 12))
        XCTAssertEqual(WikiSearchLogic.docRows(found, all: true).count, 12)
        XCTAssertEqual(WikiSearchLogic.docRows(try answer(5), all: false).count, 5, "nothing to open, no row to open it")
        XCTAssertEqual(WikiSearchLogic.entryRows(found).map(\.id), ["entry:e0"])
        guard case .doc(let hit)? = first.first else { return XCTFail("the first row is a section") }
        XCTAssertNil(hit.snippet, "only titles matched")
    }

    func testMoreThanTheServerSendsIsSaid() throws {
        let found = try answer(20, total: 34)
        XCTAssertEqual(WikiSearchLogic.docRows(found, all: false).last, .more(sent: 20, total: 34))
        XCTAssertNil(WikiSearchLogic.capped(found, all: false), "the row that opens them says it")
        XCTAssertEqual(WikiSearchLogic.capped(found, all: true), "Top 20 of 34 sections")
        XCTAssertNil(WikiSearchLogic.capped(try answer(20), all: true))
    }

    func testEntriesOnlyIsSaidOnlyWhenTheDocumentsWereLeftOut() throws {
        let left = try decode(["q": "db", "hits": [], "docs": ["searched": false, "total": 0, "words": [], "hits": []]])
        XCTAssertEqual(WikiSearchLogic.entriesOnly(left, query: "db"), WikiSearchCopy.tooShort)
        XCTAssertEqual(WikiSearchLogic.entriesOnly(left, query: "src/web"), WikiSearchCopy.pathOnly)
        XCTAssertNil(WikiSearchLogic.entriesOnly(try answer(0), query: "lease"))
        // A server that predates the documents: its entries, and nothing said about what it does not know.
        let older = try decode(["q": "db", "hits": [["id": "e1"]]])
        XCTAssertNil(older.docs)
        XCTAssertNil(WikiSearchLogic.entriesOnly(older, query: "db"))
        XCTAssertEqual(WikiSearchLogic.docRows(older, all: false), [])
    }

    func testEachWordTheServerMatchedIsMarked() {
        let english = WikiSearchLogic.highlight("The lease ends at Expiry.", words: ["expiry", "lease"])
        XCTAssertEqual(english.filter(\.match).map(\.text), ["lease", "Expiry"])
        // Chinese has no spaces to split a query on, which is why the server names the words.
        let chinese = WikiSearchLogic.highlight("会话的列表按时间排序。", words: ["会话", "列表"])
        XCTAssertEqual(chinese.filter(\.match).map(\.text), ["会话", "列表"])
        XCTAssertEqual(WikiSearchLogic.highlight("The lease.", words: nil).map(\.text), ["The lease."])
    }

    /// The words are the web palette's, by catalog key in English and Simplified Chinese.
    func testTheWordsAreTheWebs() throws {
        let web = try String(contentsOf: URL(fileURLWithPath: #filePath)
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
            .appendingPathComponent("src/web/src/components/SessionSearch.tsx"), encoding: .utf8)
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let pairs: [(String, String, (OrbitL10n) -> String)] = [
            ("WIKI_GROUP_DOCS", OrbitL10n.Sessions.listSearchWikiGroupDocs, WikiSearchCopy.documents),
            ("WIKI_GROUP_ENTRIES", OrbitL10n.Sessions.listSearchWikiGroupEntries, WikiSearchCopy.entries),
            ("WIKI_SEARCH_FAILED", OrbitL10n.Sessions.listSearchWikiFailed, WikiSearchCopy.failed),
            ("WIKI_SEARCH_RETRY", OrbitL10n.Common.retry, WikiSearchCopy.retry),
            ("WIKI_FOOT_PATH", OrbitL10n.Sessions.listSearchWikiFootPath, WikiSearchCopy.pathOnly),
            ("WIKI_FOOT_SHORT", OrbitL10n.Sessions.listSearchWikiFootShort, WikiSearchCopy.tooShort),
        ]
        for (name, key, fn) in pairs {
            XCTAssertTrue(web.contains("export const \(name) = englishT('\(key)');"), "\(name) is not bound to \(key) on the web")
            XCTAssertEqual(fn(en), en.t(key), "\(name) en mismatch")
            XCTAssertEqual(fn(zh), zh.t(key), "\(name) zh-Hans mismatch")
            XCTAssertFalse(fn(zh).isEmpty, "\(name) missing zh-Hans")
        }
        XCTAssertTrue(web.contains("export const WIKI_DOCS_FIRST = \(WikiSearchLogic.docsFirst);"))
        XCTAssertTrue(web.contains("t('sessions.listSearchWikiShowTopSections'"))
        XCTAssertTrue(web.contains("t('sessions.listSearchWikiShowAllSections'"))
        XCTAssertEqual(WikiSearchCopy.showAll(sent: 20, total: 34), "Show top 20 of 34 sections")
        XCTAssertEqual(WikiSearchCopy.showAll(sent: 12, total: 12), "Show all 12 sections")
        XCTAssertEqual(WikiSearchCopy.showAll(sent: 20, total: 34, l10n: zh),
                       zh.t(OrbitL10n.Sessions.listSearchWikiShowTopSections, ["sent": .text("20"), "total": .text("34")]))
        XCTAssertEqual(WikiSearchCopy.showAll(sent: 12, total: 12, l10n: zh),
                       zh.t(OrbitL10n.Sessions.listSearchWikiShowAllSections, ["sent": .text("12"), "total": .text("12")]))
        XCTAssertTrue(web.contains("t('sessions.listSearchWikiTopSections'"))
        XCTAssertEqual(WikiSearchCopy.top(sent: 20, total: 34, l10n: zh),
                       zh.t(OrbitL10n.Sessions.listSearchWikiTopSections, ["sent": .text("20"), "total": .text("34")]))
    }
}
