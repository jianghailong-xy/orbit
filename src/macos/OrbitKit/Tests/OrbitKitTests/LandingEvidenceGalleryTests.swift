import Foundation
import XCTest
@testable import OrbitKit

final class LandingEvidenceGalleryTests: XCTestCase {
    func testRowsAndViewerShareOrderAndOpenTheTappedPicture() throws {
        let steps = [
            ProjectLandingPlanStep(id: "pass", name: "Projects list", status: .passed,
                                   summary: "Rows line up.", evidenceFileIds: ["shared", "wide", "dark"]),
            ProjectLandingPlanStep(id: "decision", name: "Wording", status: .needsOwner,
                                   evidenceFileIds: ["wording"]),
            ProjectLandingPlanStep(id: "fail", name: "Settings footer", status: .failed,
                                   summary: "Save is clipped.", evidenceFileIds: ["light", "dark", "shared", "narrow", "wide"])
        ]
        let plan = ProjectLandingPlan(id: "plan", steps: steps)
        let candidate = ProjectLandingCandidate(id: "candidate", state: .awaitingOwner, plan: plan)
        let checks = InlineLandingCopy.evidenceItems(for: candidate, hasCoordinator: false)
        let gallery = LandingEvidenceGallery(checks: checks)

        XCTAssertEqual(gallery.rows.map(\.id), ["fail", "decision", "pass"])
        XCTAssertEqual(gallery.rows.map(\.total), [5, 1, 3])
        XCTAssertEqual(gallery.rows.map(\.overflow), [2, 0, 0])
        XCTAssertEqual(gallery.rows[0].thumbnails.map(\.fileId), ["light", "dark", "shared"])
        XCTAssertEqual(gallery.pages.map(\.fileId), ["light", "dark", "shared", "narrow", "wide",
                                                     "wording", "shared", "wide", "dark"])
        XCTAssertEqual(Set(gallery.pages.map(\.id)).count, 9)

        let tapped = gallery.rows[0].thumbnails[1]
        let index = try XCTUnwrap(gallery.index(of: tapped.id))
        XCTAssertEqual(index, 1)
        XCTAssertEqual(gallery.pages[index].fileId, "dark")
        XCTAssertEqual(gallery.pages[index].caption.name, "Settings footer")
        XCTAssertEqual(gallery.pages[index].caption.conclusion, "Save is clipped.")
        XCTAssertEqual(gallery.pages[index].caption.status, .failed)
        let passed = gallery.rows[2].thumbnails[0]
        XCTAssertEqual(gallery.index(of: passed.id), 6)
        XCTAssertEqual(gallery.pages[6].caption.name, "Projects list")
        XCTAssertEqual(gallery.pages[6].caption.conclusion, "Rows line up.")
        XCTAssertEqual(gallery.pages[6].caption.status, .passed)
    }

    func testPendingAndRetryKeepTheirPlacesWhileNonImagesAnd404Disappear() {
        typealias Download = LandingEvidenceDownload<Data>
        let check = LandingEvidenceGallery.Check(stepId: "check", name: nil,
            fileIds: ["first", "retry", "text", "missing", "last"], caption: nil, status: .passed)
        let empty = LandingEvidenceGallery.Check(stepId: "empty", name: nil,
            fileIds: ["missing"], caption: nil, status: .passed)
        let initial = LandingEvidenceGallery(checks: [check, empty])
        XCTAssertEqual(initial.rows.map(\.total), [5, 1])
        XCTAssertEqual(initial.rows[0].overflow, 2)

        var retry = Download(.failure(APIError.http(status: 503, body: nil)), decode: { $0 })
        XCTAssertEqual(retry, .failed)
        XCTAssertFalse(retry.isDiscarded)
        XCTAssertTrue(retry.startRetry())
        XCTAssertEqual(retry, .loading)
        XCTAssertFalse(retry.startRetry())
        let bytes = Data([1])
        retry = Download(.success(FetchedAttachment(data: bytes, mime: "image/png")), decode: { $0 })
        XCTAssertEqual(retry, .ready(bytes))
        XCTAssertFalse(retry.startRetry())

        let text = Download(.success(FetchedAttachment(data: bytes, mime: "text/plain")), decode: { _ in
            XCTFail("A non-image attachment must never reach the image decoder")
            return nil
        })
        let missing = Download(.failure(APIError.http(status: 404, body: nil)), decode: { $0 })
        let undecodable = Download(.success(FetchedAttachment(data: bytes, mime: "image/png")), decode: { _ in nil })
        XCTAssertTrue(text.isDiscarded)
        XCTAssertTrue(missing.isDiscarded)
        XCTAssertTrue(undecodable.isDiscarded)
        let downloads = ["retry": retry, "text": text, "missing": missing]
        let discarded = Set(downloads.compactMap { $0.value.isDiscarded ? $0.key : nil })
        let resolved = LandingEvidenceGallery(checks: [check, empty], excluding: discarded)
        XCTAssertEqual(resolved.rows.map(\.total), [3])
        XCTAssertEqual(resolved.rows[0].overflow, 0)
        XCTAssertEqual(resolved.pages.map(\.fileId), ["first", "retry", "last"])
        XCTAssertEqual(resolved.pages[1].id, initial.pages[1].id)
        XCTAssertEqual(resolved.index(of: initial.pages[4].id), 2)
    }

    func testFixTurnGroupsChecksAndPutsUnnamedAttachmentsLast() throws {
        let card = LandingFixCard(failure: .agentCheckFailed, taskTitle: "Settings", target: "main",
            agentFindings: ["Settings (FAILED): Save is clipped.", "Projects (FAILED): Rows overflow."],
            evidenceFiles: [
                LandingFixEvidence(fileId: "a", fileName: "a.png", label: "Overflow", stepName: "Settings"),
                LandingFixEvidence(fileId: "b", fileName: "b.png", stepName: "Projects"),
                LandingFixEvidence(fileId: "c", fileName: "c.png", stepName: "Settings"),
                LandingFixEvidence(fileId: "d", fileName: "d.txt", mimeType: "text/plain", stepName: "Settings"),
                LandingFixEvidence(fileId: "e", fileName: "e.png")
            ])
        let checks = LandingEvidenceGallery.fixChecks(for: card, imageAttachmentIDs: ["a", "d", "e", "other"],
                                                     l10n: OrbitL10n(.en))
        let gallery = LandingEvidenceGallery(checks: checks)
        XCTAssertEqual(gallery.rows.map { $0.check.name }, ["Settings", "Projects", nil])
        XCTAssertEqual(gallery.rows.map { $0.check.fileIds }, [["a", "c"], ["b"], ["e", "other"]])
        XCTAssertEqual(gallery.rows.map { $0.check.showsConclusion }, [false, false, true])
        XCTAssertEqual(gallery.pages[0].caption.name, "Settings · Overflow")
        XCTAssertEqual(gallery.pages[0].caption.conclusion, "Save is clipped.")
        XCTAssertEqual(gallery.pages[2].caption.conclusion, "Rows overflow.")
    }
}
