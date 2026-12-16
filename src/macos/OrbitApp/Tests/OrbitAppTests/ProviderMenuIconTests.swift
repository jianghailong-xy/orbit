import AppKit
import XCTest
@testable import OrbitApp

@MainActor
final class ProviderMenuIconTests: XCTestCase {

    private func bitmap(of image: NSImage, scale: Int = 2) throws -> NSBitmapImageRep {
        let pxW = Int(image.size.width) * scale
        let pxH = Int(image.size.height) * scale
        let rep = try XCTUnwrap(NSBitmapImageRep(
            bitmapDataPlanes: nil,
            pixelsWide: pxW,
            pixelsHigh: pxH,
            bitsPerSample: 8,
            samplesPerPixel: 4,
            hasAlpha: true,
            isPlanar: false,
            colorSpaceName: .deviceRGB,
            bytesPerRow: 0,
            bitsPerPixel: 0
        ))
        rep.size = image.size
        NSGraphicsContext.saveGraphicsState()
        NSGraphicsContext.current = NSGraphicsContext(bitmapImageRep: rep)
        image.draw(in: NSRect(origin: .zero, size: image.size))
        NSGraphicsContext.restoreGraphicsState()
        return rep
    }

    private func opaquePixelCount(in rep: NSBitmapImageRep) -> Int {
        var count = 0
        for y in 0..<rep.pixelsHigh {
            for x in 0..<rep.pixelsWide {
                if let c = rep.colorAt(x: x, y: y), c.alphaComponent > 0.1 {
                    count += 1
                }
            }
        }
        return count
    }

    func testVendorAndGenericTilesRenderNonTemplateColorImages() throws {
        let deepseek = ProviderMenuIcon.tile(provider: "deepseek", brandKey: "deepseek", label: "DeepSeek")
        XCTAssertFalse(deepseek.isTemplate)
        XCTAssertEqual(deepseek.size, NSSize(width: 16, height: 16))
        let dsRep = try bitmap(of: deepseek)
        XCTAssertGreaterThan(opaquePixelCount(in: dsRep), 500)
        // Corner/fill of DeepSeek tile should be distinctly blue.
        let corner = try XCTUnwrap(dsRep.colorAt(x: 6, y: 6))
        XCTAssertGreaterThan(corner.blueComponent, corner.redComponent + 0.2)

        let modelHub = ProviderMenuIcon.tile(provider: "modelhub", brandKey: nil, label: "ModelHub")
        XCTAssertFalse(modelHub.isTemplate)
        XCTAssertEqual(modelHub.size, NSSize(width: 16, height: 16))
        XCTAssertGreaterThan(opaquePixelCount(in: try bitmap(of: modelHub)), 500)

        // Identical key hits cache; distinct generic monogram does not collide.
        let modelHub2 = ProviderMenuIcon.tile(provider: "modelhub-sg", brandKey: nil, label: "ModelHub SG DeepSeek")
        XCTAssertTrue(modelHub === modelHub2, "same generic monogram should share cached tile")
        let openRouter = ProviderMenuIcon.tile(provider: "openrouter", brandKey: nil, label: "OpenRouter")
        XCTAssertFalse(modelHub === openRouter, "different generic monograms must not collide")
    }

    func testEngineTitleGlyphUsesColorForVibrantAndTemplateForDarkEngines() throws {
        let claude = ProviderMenuIcon.engineTitleGlyph(engine: "claude", label: "Claude Code")
        XCTAssertFalse(claude.isTemplate)
        XCTAssertGreaterThan(opaquePixelCount(in: try bitmap(of: claude)), 40)

        let deepseek = ProviderMenuIcon.engineTitleGlyph(engine: "dsh", label: "DeepSeek Harness")
        XCTAssertFalse(deepseek.isTemplate)
        XCTAssertGreaterThan(opaquePixelCount(in: try bitmap(of: deepseek)), 40)

        for (engine, label) in [("codex", "Codex"), ("cursor", "Cursor CLI"), ("grok", "Grok"), ("pi", "Pi"), ("opencode", "OpenCode")] {
            let glyph = ProviderMenuIcon.engineTitleGlyph(engine: engine, label: label)
            XCTAssertTrue(glyph.isTemplate, "\(engine) title glyph should be template for light/dark menu adaptation")
            XCTAssertGreaterThan(opaquePixelCount(in: try bitmap(of: glyph)), 20, "\(engine) title glyph must draw ink")
        }
    }

    func testGrokBrandResolvesWithMarkPath() {
        XCTAssertEqual(AgentBrand.from("grok"), .grok)
        XCTAssertEqual(AgentBrand.from("xai"), .grok)
        XCTAssertNotNil(AgentBrand.grok.markPath)
    }

    /// Pi wears its own official mark (pi.dev/favicon.svg) on #111111, not the neutral "P" monogram.
    func testPiBrandResolvesToPisOfficialMark() throws {
        XCTAssertEqual(AgentBrand.from("pi"), .pi)
        XCTAssertEqual(AgentBrand.from("Pi"), .pi)
        XCTAssertEqual(AgentBrand.pi.markPath, AgentBrand.piMark)
        // The three subpaths of the 560-unit favicon, scaled by 0.0375 and inset 1.5.
        XCTAssertEqual(AgentBrand.piMark.components(separatedBy: "Z").count - 1, 3)
        XCTAssertTrue(AgentBrand.piMark.hasPrefix("M17.25 12 L12 12 L12 6.75 L1.5 6.75 L1.5 1.5 L17.25 1.5 L17.25 12 Z"))
        let rgb = AgentBrand.pi.gradientRGB
        XCTAssertEqual(rgb.from.0, 0.067, accuracy: 0.001)
        XCTAssertEqual(rgb.to.2, 0.067, accuracy: 0.001)

        let tile = ProviderMenuIcon.tile(provider: "pi", label: "Pi")
        XCTAssertFalse(tile.isTemplate)
        let rep = try bitmap(of: tile)
        // Top-left block of the mark is white; the tile's right edge at that height is the dark ground.
        let ink = try XCTUnwrap(rep.colorAt(x: 10, y: 9))
        XCTAssertGreaterThan(ink.redComponent, 0.9)
        let ground = try XCTUnwrap(rep.colorAt(x: 27, y: 9))
        XCTAssertLessThan(ground.redComponent, 0.2)
        XCTAssertFalse(tile === ProviderMenuIcon.tile(provider: "pmodel", label: "P"), "Pi is not the generic P monogram")
    }
}
