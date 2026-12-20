import Foundation
import XCTest

/// What a suite that reads the clients' sources as text needs: the file, its code without comments, one
/// stretch of it, and the order of things in it. The helpers belong to this protocol rather than to `XCTestCase`,
/// so they cannot clash with the private ones other suites define.
///
/// A file or marker that is missing is a failure, never an `XCTSkip`: a check that opts out quietly reports green
/// on the day the thing it watches goes missing. If the thing moved, move the check with it.
protocol WiringTestCase: XCTestCase {}

extension WiringTestCase {

    /// A file by its path from the repository's root.
    func repoSource(_ relative: String, file: StaticString = #filePath, line: UInt = #line) throws -> String {
        do {
            return try WiringSources.read(relative)
        } catch {
            XCTFail("\(error)", file: file, line: line)
            throw error
        }
    }

    /// One of OrbitApp's files by its path inside `Sources/OrbitApp`.
    func appSource(_ relative: String, file: StaticString = #filePath, line: UInt = #line) throws -> String {
        try repoSource("src/macos/OrbitApp/Sources/OrbitApp/" + relative, file: file, line: line)
    }

    /// The text without its comment lines, which are free to name what the code must not do.
    func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    /// `code`, with the comments that end a line of code cut off too, and a comment line left empty.
    /// (`://` is a URL in a string, not a comment.)
    func codeWithoutTrailingComments(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false).map { line -> String in
            var from = line.startIndex
            while let slashes = line.range(of: "//", range: from..<line.endIndex) {
                if slashes.lowerBound > line.startIndex, line[line.index(before: slashes.lowerBound)] == ":" {
                    from = slashes.upperBound
                    continue
                }
                return String(line[..<slashes.lowerBound])
            }
            return String(line)
        }.joined(separator: "\n")
    }

    /// From the first `start` through the next `end` after it, `end` INCLUDED.
    func slice(_ text: String, from start: String, to end: String,
               file: StaticString = #filePath, line: UInt = #line) throws -> String {
        let (lower, upper) = try markers(text, start, end, file: file, line: line)
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    /// From the first `start` up to the next `end` after it, `end` EXCLUDED; to the end of the text without one.
    func section(_ text: String, from start: String, to end: String? = nil,
                 file: StaticString = #filePath, line: UInt = #line) throws -> String {
        guard let end else {
            let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`", file: file, line: line)
            return String(text[lower.lowerBound...])
        }
        let (lower, upper) = try markers(text, start, end, file: file, line: line)
        return String(text[lower.lowerBound..<upper.lowerBound])
    }

    /// Every literal is there, and their first occurrences come in the order given.
    func assertOrder(_ text: String, _ literals: [String], _ what: String,
                     file: StaticString = #filePath, line: UInt = #line) {
        let positions = literals.map { text.range(of: $0)?.lowerBound }
        XCTAssertFalse(positions.contains(nil), "\(what): lost \(literals.filter { text.range(of: $0) == nil })",
                       file: file, line: line)
        let found = positions.compactMap { $0 }
        XCTAssertEqual(found, found.sorted(), "\(what) is no longer in the order \(literals)", file: file, line: line)
    }

    /// `XCTUnwrap` records the failure and throws.
    private func markers(_ text: String, _ start: String, _ end: String, file: StaticString, line: UInt) throws
        -> (Range<String.Index>, Range<String.Index>) {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`", file: file, line: line)
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`", file: file, line: line)
        return (lower, upper)
    }
}

/// The repository's files, each read once per test run.
private enum WiringSources {
    struct Missing: Error, CustomStringConvertible {
        let path: String
        var description: String { "\(path) was not found. If it moved, move this check with it, don't delete it." }
    }

    private static let lock = NSLock()
    private static var texts: [String: String] = [:]

    /// The nearest directory above this file that holds `src/macos/OrbitApp`.
    private static let root: URL? = {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while dir.path != "/" {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/macos/OrbitApp").path) { return dir }
            dir = dir.deletingLastPathComponent()
        }
        return nil
    }()

    static func read(_ relative: String) throws -> String {
        lock.lock()
        defer { lock.unlock() }
        if let text = texts[relative] { return text }
        guard let url = root?.appendingPathComponent(relative),
              FileManager.default.fileExists(atPath: url.path) else { throw Missing(path: relative) }
        let text = try String(contentsOf: url, encoding: .utf8)
        texts[relative] = text
        return text
    }
}
