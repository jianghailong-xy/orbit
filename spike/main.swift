import SwiftUI
import AppKit

let args = CommandLine.arguments
func arg(_ name: String, _ def: String) -> String {
    if let i = args.firstIndex(of: "-" + name), i + 1 < args.count { return args[i + 1] }
    return def
}
let mode = arg("mode", "none")
let scale = CGFloat(Double(arg("scale", "1")) ?? 1)
let fontScale = CGFloat(Double(arg("fonts", "1")) ?? 1)
let outDir = arg("out", "/tmp")
var logLines: [String] = []
func log(_ s: String) { logLines.append(s); print("[\(mode)] \(s)"); fflush(stdout) }

final class Probe: ObservableObject {
    @Published var clicks = 0
    var buttonFrame: CGRect = .zero
    var textFrame: CGRect = .zero
    weak var textView: NSTextView?
}
let probe = Probe()

struct AppKitText: NSViewRepresentable {
    func makeNSView(context: Context) -> NSTextView {
        let tv = NSTextView()
        tv.isEditable = false; tv.isSelectable = true; tv.drawsBackground = false
        tv.textContainerInset = .zero; tv.textContainer?.lineFragmentPadding = 0
        tv.string = "NSTextView line ABCDEFGHIJKLMNOPQRSTUVWXYZ 0123456789 中文选择"
        tv.font = .systemFont(ofSize: 14 * fontScale)
        probe.textView = tv
        return tv
    }
    func updateNSView(_ nsView: NSTextView, context: Context) {}
}

struct Content: View {
    @ObservedObject var p = probe
    var body: some View {
        HStack(spacing: 0) {
            VStack(alignment: .leading, spacing: 6) {
                ForEach(0..<8, id: \.self) { i in
                    Label("Sidebar row \(i) 会话列表", systemImage: "folder").font(.system(size: 14 * fontScale))
                }
                Spacer()
            }
            .padding(12).frame(width: 220).background(Color.gray.opacity(0.12))
            VStack(alignment: .leading, spacing: 12) {
                Text("Heading 标题 \(mode) x\(String(format: "%.2f", scale))").font(.system(size: 20 * fontScale, weight: .semibold))
                Text("Body at 14pt. The quick brown fox jumps over the lazy dog. 中文正文显示效果。").font(.system(size: 14 * fontScale))
                Button("Click me (\(p.clicks))") { p.clicks += 1 }
                    .background(GeometryReader { g in Color.clear.onAppear { probe.buttonFrame = g.frame(in: .named("content")) } })
                AppKitText().frame(width: 420, height: 22)
                    .background(GeometryReader { g in Color.clear.onAppear { probe.textFrame = g.frame(in: .named("content")) } })
                TextField("field", text: .constant("TextField content 输入框")).frame(width: 300)
                Spacer()
            }
            .padding(20).frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .topLeading)
        }
        .coordinateSpace(name: "content")
    }
}

final class Delegate: NSObject, NSApplicationDelegate {
    var window: NSWindow!
    func applicationDidFinishLaunching(_ n: Notification) {
        log("launched"); fflush(stdout)
        let size = NSSize(width: 900, height: 520)
        window = NSWindow(contentRect: NSRect(origin: NSPoint(x: 40, y: 200), size: size),
                          styleMask: [.titled, .closable, .resizable], backing: .buffered, defer: false)
        window.title = "zoom \(mode)"
        switch mode {
        case "scroll":
            let sv = NSScrollView(frame: NSRect(origin: .zero, size: size))
            sv.hasVerticalScroller = false; sv.hasHorizontalScroller = false
            sv.allowsMagnification = true
            let host = NSHostingView(rootView: Content())
            host.frame = NSRect(x: 0, y: 0, width: size.width / scale, height: size.height / scale)
            sv.documentView = host
            sv.magnification = scale
            window.contentView = sv
        case "bounds":
            let host = NSHostingView(rootView: Content())
            window.contentView = host
            host.setBoundsSize(NSSize(width: size.width / scale, height: size.height / scale))
        case "effect":
            window.contentView = NSHostingView(rootView: GeometryReader { g in
                Content().frame(width: g.size.width / scale, height: g.size.height / scale)
                    .scaleEffect(scale, anchor: .topLeading)
            })
        default:
            window.contentView = NSHostingView(rootView: Content())
        }
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { self.run() }
    }

    func click(_ logical: CGPoint) {
        let cv = window.contentView!
        let p = NSPoint(x: logical.x * scale, y: cv.frame.height - logical.y * scale)
        for type in [NSEvent.EventType.leftMouseDown, .leftMouseUp] {
            let e = NSEvent.mouseEvent(with: type, location: p, modifierFlags: [], timestamp: ProcessInfo.processInfo.systemUptime,
                                       windowNumber: window.windowNumber, context: nil, eventNumber: 0, clickCount: 1, pressure: 1)!
            NSApp.postEvent(e, atStart: false)
        }
    }

    func run() {
        log("run start")
        let shot = "\(outDir)/\(mode)-\(scale)-f\(fontScale).png"
        let t = Process(); t.launchPath = "/usr/sbin/screencapture"; t.arguments = ["-o", "-x", "-l", "\(window.windowNumber)", shot]
        try? t.run()
        let deadline = Date().addingTimeInterval(10); while t.isRunning && Date() < deadline { RunLoop.current.run(until: Date().addingTimeInterval(0.1)) }
        log("screencapture running=\(t.isRunning) status=\(t.isRunning ? -1 : Int(t.terminationStatus))"); if t.isRunning { t.terminate() }
        log("contentView frame=\(window.contentView!.frame) bounds=\(window.contentView!.bounds)")
        log("buttonFrame(logical)=\(probe.buttonFrame) textFrame=\(probe.textFrame)")
        let b = probe.buttonFrame
        click(CGPoint(x: b.midX, y: b.midY))
        DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
            log("clicks after button click = \(probe.clicks) (want 1)")
            let tf = probe.textFrame
            let target = CGPoint(x: tf.minX + 100, y: tf.midY)
            self.click(target)
            DispatchQueue.main.asyncAfter(deadline: .now() + 0.5) {
                if let tv = probe.textView, let lm = tv.layoutManager, let tc = tv.textContainer {
                    let expect = lm.characterIndex(for: NSPoint(x: 100, y: tf.height / 2), in: tc, fractionOfDistanceBetweenInsertionPoints: nil)
                    log("textView selected=\(tv.selectedRange().location) expected≈\(expect) visibleRect=\(tv.visibleRect) backingScale=\(self.window.backingScaleFactor)")
                }
                try? logLines.joined(separator: "\n").write(toFile: "\(outDir)/\(mode)-\(scale)-f\(fontScale).txt", atomically: true, encoding: .utf8)
                NSApp.terminate(nil)
            }
        }
    }
}

let app = NSApplication.shared
app.setActivationPolicy(.regular)
let d = Delegate()
app.delegate = d
app.run()
