import Foundation
import XCTest
@testable import OrbitKit

/// `LandingPolicyDiff` against `src/shared/src/landing-policy-diff.fixture.json`, the cases the web's
/// `landingPolicyDiff.test.ts` and Android's `LandingPolicyDiffTest` read too.
final class LandingPolicyDiffTests: XCTestCase {
    private static let path = "src/shared/src/landing-policy-diff.fixture.json"

    private func fixtureCases() throws -> [[String: Any]] {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let file = dir.appendingPathComponent(Self.path)
            if FileManager.default.fileExists(atPath: file.path) {
                let json = try JSONSerialization.jsonObject(with: Data(contentsOf: file)) as? [String: Any]
                return json?["cases"] as? [[String: Any]] ?? []
            }
            dir = dir.deletingLastPathComponent()
        }
        throw NSError(domain: "LandingPolicyDiffTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "\(Self.path) was not found above this test file"])
    }

    private func expected(_ json: [String: Any]) -> LandingPolicyDiff {
        switch json["state"] as? String {
        case "first": return .first
        case "unchanged": return .unchanged
        default:
            let clauses = (json["clauses"] as? [[String: Any]] ?? []).map { clause in
                LandingPolicyDiff.Clause(
                    label: clause["label"] as? String,
                    runs: (clause["runs"] as? [[String: Any]] ?? []).map {
                        LandingPolicyDiff.Run(op: LandingPolicyDiff.Op(rawValue: $0["op"] as? String ?? "")!,
                                              text: $0["text"] as? String ?? "")
                    })
            }
            return .changed(summary: json["summary"] as? String ?? "", clauses: clauses)
        }
    }

    func testEverySharedCase() throws {
        let cases = try fixtureCases()
        XCTAssertGreaterThan(cases.count, 5)
        for item in cases {
            let got = LandingPolicyDiff.of(previous: item["previous"] as? String ?? "",
                                           proposed: item["proposed"] as? String ?? "")
            XCTAssertEqual(got, expected(item["expected"] as? [String: Any] ?? [:]),
                           "shared case failed: \(item["name"] ?? "")")
        }
    }

    func testMiddleTooLargeToCompareIsOneReplacement() {
        let size = Int(Double(LandingPolicyDiff.lcsCellLimit).squareRoot().rounded(.up)) + 1
        func words(_ prefix: String) -> String { (0..<size).map { "\(prefix)\($0)" }.joined(separator: " ") }
        guard case .changed(let summary, let clauses) = LandingPolicyDiff.of(
            previous: "Keep \(words("a")) end.", proposed: "Keep \(words("b")) end.") else {
            return XCTFail("expected a change")
        }
        XCTAssertEqual(summary, "1 replacement")
        XCTAssertEqual(clauses[0].runs.map(\.op), [.kept, .removed, .inserted, .kept])
    }
}
