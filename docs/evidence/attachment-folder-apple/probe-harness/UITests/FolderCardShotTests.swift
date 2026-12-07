import XCTest

// TEMPORARY evidence probe (see ../README.md): photographs the folder card on an iPhone in light
// and dark. PNGs land in SHOTS_DIR and ride the xcresult as attachments.
final class FolderCardShotTests: XCTestCase {
    override func setUpWithError() throws { continueAfterFailure = true }

    func testTheFolderCardInLightAndDark() throws {
        for dark in [false, true] {
            let app = XCUIApplication()
            app.launchArguments = dark ? ["-dark"] : []
            app.launch()
            // The card drawn from the payload: the link's words and the count in its head, the
            // bundle's other files as rows, eight pictures before "Show all 9 pictures".
            XCTAssertTrue(app.staticTexts["Before/after screenshots"].waitForExistence(timeout: 20),
                          "the card's head is on screen")
            XCTAssertTrue(app.staticTexts["11 files"].exists)
            // "Show all" and the file rows are buttons in the tree, not static text.
            XCTAssertTrue(app.buttons["Show all 9 pictures"].waitForExistence(timeout: 20))
            XCTAssertTrue(app.buttons["console.json"].exists)
            XCTAssertTrue(app.staticTexts["00-page.png"].exists)
            Thread.sleep(forTimeInterval: 1.5)   // let the thumbnails settle
            save(XCUIScreen.main.screenshot().pngRepresentation,
                 dark ? "iphone-attachment-folder-dark" : "iphone-attachment-folder-light")
            app.terminate()
        }
    }

    private func save(_ png: Data, _ name: String) {
        let attachment = XCTAttachment(data: png, uniformTypeIdentifier: "public.png")
        attachment.name = name
        attachment.lifetime = .keepAlways
        add(attachment)
        guard let dir = ProcessInfo.processInfo.environment["SHOTS_DIR"] else { return }
        try? png.write(to: URL(fileURLWithPath: dir).appendingPathComponent("\(name).png"))
    }
}
