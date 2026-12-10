import Foundation
import XCTest
@testable import OrbitApp

final class LinkDetectionTests: XCTestCase {
    private func matchedURLs(_ text: String) -> [(substring: String, url: String)] {
        let ns = text as NSString
        return LinkDetection.matches(in: text).map { (ns.substring(with: $0.range), $0.url.absoluteString) }
    }

    func testMatchesExplicitHTTPAndHTTPSOnly() {
        let text = "Visit https://orbitd.io/docs and http://localhost:3000/api?x=1#top, not www.example.com or user@example.com."
        let hits = matchedURLs(text)
        XCTAssertEqual(hits.map(\.substring), [
            "https://orbitd.io/docs",
            "http://localhost:3000/api?x=1#top",
        ])
        XCTAssertEqual(hits.map(\.url), [
            "https://orbitd.io/docs",
            "http://localhost:3000/api?x=1#top",
        ])
    }

    func testSkipsBareDomainsEmailsAndGluedPrefixes() {
        XCTAssertTrue(LinkDetection.matches(in: "www.orbitd.io alice@orbitd.io ftp://orbitd.io").isEmpty)
        XCTAssertTrue(LinkDetection.matches(in: "foohttps://orbitd.io barhttp://example.com").isEmpty)
        XCTAssertTrue(LinkDetection.matches(in: "https:// http:// https:///path http://.").isEmpty)
    }

    func testTrimsSentencePunctuationAndPreservesBalancedBrackets() {
        let text = "See (https://en.wikipedia.org/wiki/Foo_(bar)), [https://orbitd.io/a?b=1], 'https://orbitd.io/O'Reilly', and https://example.com/end."
        let hits = matchedURLs(text)
        XCTAssertEqual(hits.map(\.substring), [
            "https://en.wikipedia.org/wiki/Foo_(bar)",
            "https://orbitd.io/a?b=1",
            "https://orbitd.io/O'Reilly",
            "https://example.com/end",
        ])
    }

    func testStopsAtMarkdownDelimitersAndFullwidthPunctuation() {
        let text = "<https://orbitd.io/one>, `https://orbitd.io/two`, https://orbitd.io/three\u{FF0C}https://orbitd.io/four\u{3002}"
        let hits = matchedURLs(text)
        XCTAssertEqual(hits.map(\.substring), [
            "https://orbitd.io/one",
            "https://orbitd.io/two",
            "https://orbitd.io/three",
            "https://orbitd.io/four",
        ])
    }

    func testSupportsIPv6AndCaseInsensitiveSchemes() {
        let text = "Check http://[::1]:8080/health and HTTPS://Example.COM/Run."
        let hits = matchedURLs(text)
        XCTAssertEqual(hits.map(\.substring), [
            "http://[::1]:8080/health",
            "HTTPS://Example.COM/Run",
        ])
    }

    func testLinkifyingPreservesExistingMarkdownLinks() throws {
        var md = try AttributedString(
            markdown: "[https://label.example](https://target.example) and https://bare.example.",
            options: .init(interpretedSyntax: .inlineOnlyPreservingWhitespace)
        )
        md = LinkDetection.linkifying(md)
        let linkedRuns = md.runs.compactMap { run -> (String, String)? in
            guard let link = run.link else { return nil }
            return (String(md[run.range].characters), link.absoluteString)
        }
        XCTAssertEqual(linkedRuns.count, 2)
        XCTAssertEqual(linkedRuns[0].0, "https://label.example")
        XCTAssertEqual(linkedRuns[0].1, "https://target.example")
        XCTAssertEqual(linkedRuns[1].0, "https://bare.example")
        XCTAssertEqual(linkedRuns[1].1, "https://bare.example")
    }
}
