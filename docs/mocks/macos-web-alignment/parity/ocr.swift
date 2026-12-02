// The Mac pictures' text lines, read with Vision: the Mac's layout boxes for the parity check (compare.mjs).
// SwiftUI's views answer nothing to in-process accessibility on a CI Mac, so the words on the picture are the
// nearest thing to the web's DOM boxes: each line's words and box, in the picture's pixels from its top left.
//
//   swift ocr.swift <out dir> <picture.png>...     # writes <out dir>/<picture>.boxes.json for each picture
import Foundation
import ImageIO
import Vision

let args = Array(CommandLine.arguments.dropFirst())
guard args.count >= 1 else {
    FileHandle.standardError.write(Data("usage: swift ocr.swift <out dir> <picture.png>...\n".utf8))
    exit(2)
}
let outDir = URL(fileURLWithPath: args[0])
try? FileManager.default.createDirectory(at: outDir, withIntermediateDirectories: true)
var failed = 0
for path in args.dropFirst() {
    let url = URL(fileURLWithPath: path)
    guard let source = CGImageSourceCreateWithURL(url as CFURL, nil),
          let image = CGImageSourceCreateImageAtIndex(source, 0, nil) else {
        print("unreadable: \(path)"); failed += 1; continue
    }
    let request = VNRecognizeTextRequest()
    request.recognitionLevel = .accurate
    request.usesLanguageCorrection = false
    request.recognitionLanguages = ["en-US"]
    do { try VNImageRequestHandler(cgImage: image, options: [:]).perform([request]) } catch {
        print("vision failed on \(path): \(error)"); failed += 1; continue
    }
    let width = Double(image.width), height = Double(image.height)
    let boxes: [[String: Any]] = (request.results ?? []).compactMap { line in
        guard let text = line.topCandidates(1).first?.string else { return nil }
        let b = line.boundingBox // normalised, origin at the bottom left
        return ["tag": "text", "text": text,
                "x": Int((b.minX * width).rounded()), "y": Int(((1 - b.maxY) * height).rounded()),
                "w": Int((b.width * width).rounded()), "h": Int((b.height * height).rounded())]
    }
    let name = url.deletingPathExtension().lastPathComponent + ".boxes.json"
    let data = try JSONSerialization.data(withJSONObject: boxes, options: [.sortedKeys])
    try data.write(to: outDir.appendingPathComponent(name))
    print("\(url.lastPathComponent): \(boxes.count) lines")
}
exit(failed == 0 ? 0 : 1)
