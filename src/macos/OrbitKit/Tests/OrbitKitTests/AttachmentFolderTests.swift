import Foundation
import XCTest
@testable import OrbitKit
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif

private final class FolderDoorURLProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> (status: Int, data: Data))?

    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let handler = Self.handler else {
            client?.urlProtocol(self, didFailWithError: APIError.invalidResponse)
            return
        }
        let answer = handler(request)
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.status,
                                       httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: answer.data)
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}

private final class FolderDoorRecorder: @unchecked Sendable {
    private let lock = NSLock()
    private var storage: [String] = []

    func append(_ request: URLRequest) {
        lock.lock()
        storage.append("\(request.httpMethod ?? "") \(request.url?.path ?? "")")
        lock.unlock()
    }

    var sent: [String] {
        lock.lock()
        defer { lock.unlock() }
        return storage
    }
}

/// A reply's link to a folder bundle (`file_upload` of a directory): the folder route's answer and
/// how the card reads it — pictures for the grid, other and expired files as chips, eight pictures
/// before "Show all". Mirrors web's Transcript.attachmentFolder.test.tsx.
final class AttachmentFolderTests: XCTestCase {

    override func tearDown() {
        FolderDoorURLProtocol.handler = nil
        super.tearDown()
    }

    private func client() -> APIClient {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.protocolClasses = [FolderDoorURLProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!,
                         tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: configuration))
    }

    private func answer(_ json: String, status: Int = 200) -> FolderDoorRecorder {
        let recorder = FolderDoorRecorder()
        FolderDoorURLProtocol.handler = { request in
            recorder.append(request)
            return (status, Data(json.utf8))
        }
        return recorder
    }

    /// The web test's bundle: ten screenshots and a console log.
    private let shots = AttachmentFolder(
        id: "shots", name: "sbs-live", label: "before vs after",
        files: (0..<10).map { n in
            AttachmentFolder.File(id: "p\(n)", path: String(format: "%02d-page.png", n),
                                  mimeType: "image/png", sizeBytes: 100)
        } + [AttachmentFolder.File(id: "log", path: "console.json",
                                   mimeType: "application/json", sizeBytes: 50)])

    func testTheGridSplitsPicturesFromChips() {
        XCTAssertEqual(shots.pictures.map(\.id), (0..<10).map { "p\($0)" })
        XCTAssertEqual(shots.others.map(\.path), ["console.json"])
        XCTAssertEqual(shots.countLine, "11 files")
        XCTAssertEqual(AttachmentFolder(id: "one", name: nil, label: nil,
                                        files: [AttachmentFolder.File(id: "a", path: "a.txt",
                                                                      mimeType: "text/plain", sizeBytes: 1)]).countLine,
                       "1 file")
    }

    func testAnExpiredPictureLeavesTheGridForTheChips() {
        var files = shots.files
        files[3] = AttachmentFolder.File(id: "p3", path: "03-page.png", mimeType: "image/png",
                                         sizeBytes: 100, expiredAt: "2026-12-01T00:00:00Z")
        let folder = AttachmentFolder(id: "shots", name: "sbs-live", label: "before vs after", files: files)
        XCTAssertEqual(folder.pictures.count, 9)
        XCTAssertEqual(folder.others.map(\.id), ["p3", "log"])
    }

    func testSvgAndPdfAreChipsNotPictures() {
        XCTAssertFalse(AttachmentFolder.isRasterImage("image/svg+xml"))
        XCTAssertFalse(AttachmentFolder.isRasterImage("application/pdf"))
        XCTAssertTrue(AttachmentFolder.isRasterImage("image/png"))
        XCTAssertTrue(AttachmentFolder.isRasterImage("IMAGE/JPEG"))
        XCTAssertTrue(AttachmentFolder.isRasterImage("image/webp; charset=binary"))
    }

    func testEightPicturesThenShowAll() {
        XCTAssertEqual(shots.shownPictures(all: false).count, 8)
        XCTAssertEqual(shots.shownPictures(all: false).last?.id, "p7")
        XCTAssertEqual(shots.shownPictures(all: true).count, 10)
        XCTAssertEqual(shots.showAllLine, "Show all 10 pictures")
        let few = AttachmentFolder(id: "few", name: nil, label: nil,
                                   files: [AttachmentFolder.File(id: "a", path: "a.png",
                                                                 mimeType: "image/png", sizeBytes: 1)])
        XCTAssertNil(few.showAllLine)
        XCTAssertEqual(few.shownPictures(all: false).count, 1)
    }

    func testTheTitleIsTheLinksOwnWordsFirst() {
        XCTAssertEqual(shots.title(linkText: "Before/after screenshots"), "Before/after screenshots")
        XCTAssertEqual(shots.title(linkText: nil), "before vs after")
        XCTAssertEqual(shots.title(linkText: "  "), "before vs after")
        let bare = AttachmentFolder(id: "b", name: "shots.zip", label: nil, files: [])
        XCTAssertEqual(bare.title(linkText: nil), "shots.zip")
        XCTAssertEqual(AttachmentFolder(id: "b", name: nil, label: nil, files: []).title(linkText: nil), "Folder")
    }

    func testTheRouteAnswersABundleAndASingleFile() async throws {
        let body = try String(decoding: JSONEncoder().encode(shots), as: UTF8.self)
        let recorder = answer(#"{"folder":"# + body + "}")
        let folder = try await client().attachmentFolder("shots")
        XCTAssertEqual(folder, shots)
        XCTAssertEqual(recorder.sent, ["GET /api/attachments/shots/folder"])

        _ = answer(#"{"folder":null}"#)
        let single = try await client().attachmentFolder("inv")
        XCTAssertNil(single)
    }

    /// Another account's id, or an unknown one, is a 404 — the link keeps its chip.
    func testAnUnknownIdIsAServerError() async throws {
        _ = answer(#"{"message":"attachment not found","statusCode":404}"#, status: 404)
        do {
            _ = try await client().attachmentFolder("gone")
            XCTFail("a 404 is not a folder")
        } catch APIError.http(let status, _) {
            XCTAssertEqual(status, 404)
        }
    }
}
