import SwiftUI
import WebKit
import OrbitKit

// A section's diagram (contract `docs.diagram`), drawn as the web's `WikiDiagram.tsx` draws it: the Mermaid flowchart
// the server wrote out again, rendered with the web's options by the `beautiful-mermaid` build `src/web/package.json`
// pins, which the app carries (`Resources/beautiful-mermaid.min.js`) — in Orbit's light or dark theme, at its own size.
// A left-to-right one wider than the column is drawn top to bottom when that is narrower; one still wider scrolls
// sideways rather than shrinking its words. Its source shows as code when it does not draw.
//
// The web view is a picture and nothing more. It takes no touch or click (the page's scroll views move it, and on the
// Mac a wheel turned over it is handed to them); its page may load nothing (its Content-Security-Policy); every
// navigation after its own page is refused; and the page has no handler of the app's to call — the drawing is asked
// for with `callAsyncJavaScript`, which answers with its size.

/// A section's diagram block.
struct WikiDiagram: View {
    @Environment(\.l10n) private var l10n
    let source: String

    @Environment(\.colorScheme) private var colorScheme
    /// The drawn diagram's size; nil while it draws.
    @State private var size: CGSize?
    @State private var failed = false
    /// The width inside the figure, which a left-to-right diagram is turned top to bottom to fit; 0 until it is known.
    @State private var room: CGFloat = 0

    var body: some View {
        if failed || WikiDiagramPage.mermaid == nil {
            WikiDocCode(text: source)
        } else {
            HorizontalScrollView {
                WikiDiagramWeb(source: source, dark: colorScheme == .dark, room: room) { drawn in
                    if let drawn { size = drawn } else { failed = true }
                }
                // While it draws, the column's width and the web's 120 px; then the diagram's own size.
                .frame(width: size?.width, height: size?.height ?? 120)
                .padding(12)
                // At least the column's width, so a diagram narrower than the column stands in its middle.
                .containerRelativeFrame(.horizontal) { column, _ in max(column, (size?.width ?? 0) + 24) }
            }
            .onGeometryChange(for: CGFloat.self) { $0.size.width } action: { room = max(0, ($0 - 24).rounded(.down)) }
            .scrollBounceBehavior(.basedOnSize, axes: .horizontal)
            .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8, style: .continuous))
            .accessibilityElement(children: .ignore)
            .accessibilityLabel(WikiDocCopy.diagram(l10n))
            .accessibilityAddTraits(.isImage)
        }
    }
}

/// The page a diagram is drawn in, and what draws it.
@MainActor
enum WikiDiagramPage {
    /// The beautiful-mermaid build, run in each diagram's page before it is drawn; nil when the app was built without
    /// it. In the iOS app and in the Mac app (`build-dmg.sh` copies it) it is the main bundle's; under `swift run`, in
    /// the package's resource bundle beside the executable.
    static let mermaid: WKUserScript? = {
        let file = Bundle.main.url(forResource: "beautiful-mermaid.min", withExtension: "js")
            ?? Bundle(url: Bundle.main.bundleURL.appendingPathComponent("OrbitApp_OrbitApp.bundle"))?
                .url(forResource: "beautiful-mermaid.min", withExtension: "js")
        guard let file, let source = try? String(contentsOf: file, encoding: .utf8) else { return nil }
        // A user script runs as the page's own code: the bundle's `globalThis.beautifulMermaid` is visible to `draw`.
        return WKUserScript(source: source, injectionTime: .atDocumentEnd, forMainFrameOnly: true)
    }()

    /// The page: a transparent body that may load nothing, with the drawn diagram in its figure.
    static let html = """
        <!doctype html>
        <html><head>
        <meta charset="utf-8">
        <meta name="viewport" content="width=device-width, initial-scale=1, shrink-to-fit=no">
        <meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
        <style>
        html, body { margin: 0; background: transparent; }
        body { font-family: -apple-system, system-ui, sans-serif; -webkit-text-size-adjust: 100%; -webkit-user-select: none; cursor: default; }
        svg { display: block; }
        </style>
        </head><body><div id="figure"></div></body></html>
        """

    /// The web's drawing, with `source`, `dark` and `room` (the width inside the figure, 0 while unknown) as its
    /// arguments: the drawn SVG goes into the figure, finished as the web finishes it, and its size comes back. A theme's
    /// pictures are drawn once and kept, so a new room only picks between them. Mermaid's own working elements go on the
    /// body beside the figure, so a drawing still under way is untouched. The Android app's page runs the same lines
    /// (`WikiDiagramPage.DRAW` in WikiDiagram.kt), between the same two marks.
    static let draw = #"""
        // wiki diagram drawing: from here
        const colors = {
          light: { bg: '#f7f8fa', fg: '#1f2329', line: '#8c95a3', accent: '#646a73', muted: '#57606a', surface: '#ffffff', border: '#cbd2dc' },
          dark: { bg: '#17171a', fg: '#d4d9e0', line: '#7d8594', accent: '#9ba3b2', muted: '#9ba3b2', surface: '#23252b', border: '#424752' },
        };
        const c = dark ? colors.dark : colors.light;
        const fontFamily = getComputedStyle(document.body).fontFamily;
        const options = { ...c, transparent: true, padding: 16, nodeSpacing: 22, layerSpacing: 28 };
        const CJK = /[\u2e80-\u9fff\uf900-\ufaff\ufe30-\ufe4f\uff00-\uffef]/u;
        const vlen = (text) => {
          let n = 0;
          for (const ch of text) n += CJK.test(ch) ? 2 : 1;
          return n;
        };
        const wrapLabel = (text, max) => {
          if (vlen(text) <= max || /<br\s*\/?>/iu.test(text)) return text;
          const lines = [];
          let cur = '', curLen = 0;
          for (const tok of text.split(/(\s+)/u)) {
            if (!tok) continue;
            if (/^\s+$/u.test(tok)) { if (cur) { cur += ' '; curLen += 1; } continue; }
            const w = vlen(tok);
            if (curLen > 0 && curLen + w > max) { lines.push(cur.trimEnd()); cur = ''; curLen = 0; }
            if (w > max && CJK.test(tok)) {
              for (const ch of tok) {
                const cw = CJK.test(ch) ? 2 : 1;
                if (curLen + cw > max && cur) { lines.push(cur); cur = ch; curLen = cw; }
                else { cur += ch; curLen += cw; }
              }
            } else { cur += tok; curLen += w; }
          }
          if (cur.trimEnd()) lines.push(cur.trimEnd());
          return lines.join('<br/>');
        };
        const wrap = (src) => !/^\s*(?:flowchart|graph)\s+/iu.test(src) ? src : src.split('\n').map((line) =>
          /^\s*subgraph\b/iu.test(line) ? line : line.replace(/([\[({])"([^"\n]+)"([\])}])/gu, (_, o, l, cl) => o + '"' + wrapLabel(l, o === '{' ? 22 : 34) + '"' + cl)
        ).join('\n');
        const roundTopRect = (rect, r) => {
          const x = Number(rect.getAttribute('x')), y = Number(rect.getAttribute('y'));
          const w = Number(rect.getAttribute('width')), h = Number(rect.getAttribute('height'));
          if (!Number.isFinite(x) || !Number.isFinite(y) || w <= 0 || h <= 0) return;
          const cr = Math.min(r, w / 2, h);
          const path = document.createElementNS(rect.namespaceURI, 'path');
          path.setAttribute('d', 'M' + x + ',' + (y + h) + ' V' + (y + cr) + ' A' + cr + ',' + cr + ' 0 0 1 ' + (x + cr) + ',' + y + ' H' + (x + w - cr) + ' A' + cr + ',' + cr + ' 0 0 1 ' + (x + w) + ',' + (y + cr) + ' V' + (y + h) + ' Z');
          for (const attr of ['fill', 'stroke', 'stroke-width', 'class']) {
            const val = rect.getAttribute(attr);
            if (val !== null) path.setAttribute(attr, val);
          }
          rect.replaceWith(path);
        };
        const entities = { '#quot;': '"', '#35;': '#', '#lt;': '<', '#gt;': '>', '#amp;': '&' };
        const finish = (svg, id) => {
          if (id && !svg.id) svg.setAttribute('id', id);
          const style = svg.querySelector('style');
          if (style && style.textContent) {
            let css = style.textContent.replace(/^\s*@import\s+url\([^)]*\);\s*$/gmu, '');
            if (fontFamily) css = css.replace(/text\s*\{\s*font-family:[^}]*\}/u, 'text { font-family: ' + fontFamily + '; }');
            style.textContent = css;
          }
          for (const rect of svg.querySelectorAll('g.node[data-shape="rectangle"] > rect')) { rect.setAttribute('rx', '6'); rect.setAttribute('ry', '6'); }
          for (const shape of svg.querySelectorAll('g.node rect, g.node polygon, g.node ellipse, g.node line')) {
            if (shape.getAttribute('stroke-width') === '0.75') shape.setAttribute('stroke-width', '1');
          }
          for (const edge of svg.querySelectorAll('polyline.edge')) { edge.setAttribute('stroke-width', '1.2'); edge.setAttribute('stroke-linejoin', 'round'); }
          for (const pill of svg.querySelectorAll('g.edge-label > rect')) {
            const y = Number(pill.getAttribute('y')), h = Number(pill.getAttribute('height'));
            if (Number.isFinite(y) && h >= 26) { pill.setAttribute('y', String(y + 4)); pill.setAttribute('height', String(h - 8)); }
            pill.setAttribute('rx', '6'); pill.setAttribute('ry', '6');
          }
          for (const [selector, radius] of [['g.subgraph', 8], ['g.entity', 6]]) {
            for (const group of svg.querySelectorAll(selector)) {
              const rects = Array.from(group.children).filter((child) => child.tagName.toLowerCase() === 'rect');
              if (rects[0]) { rects[0].setAttribute('rx', String(radius)); rects[0].setAttribute('ry', String(radius)); }
              if (rects[1]) roundTopRect(rects[1], radius);
            }
          }
          for (const node of svg.querySelectorAll('text, tspan')) {
            for (const child of node.childNodes) {
              if (child.nodeType === 3 && child.nodeValue && child.nodeValue.includes('#')) {
                child.nodeValue = child.nodeValue.replace(/#(?:quot|35|lt|gt|amp);/gu, (m) => entities[m] || m);
              }
            }
          }
        };
        const turned = /^flowchart LR\n/u.test(source) ? source.replace(/^flowchart LR/u, 'flowchart TB') : null;
        const widthOf = (svg) => Number((/viewBox="[-\d.e]+ [-\d.e]+ ([\d.e]+)/u.exec(svg) || [])[1]) || 0;
        const pictures = window.wikiDiagramPictures || (window.wikiDiagramPictures = {});
        const key = (dark ? 'dark' : 'light') + '\n' + source;
        pictures[key] = pictures[key] || (() => {
          const written = beautifulMermaid.renderMermaidSVG(wrap(source), options);
          let other = null;
          if (turned !== null) { try { other = beautifulMermaid.renderMermaidSVG(wrap(turned), options); } catch {} }
          return { written, turned: other };
        })();
        const drawn = pictures[key];
        const useTurned = drawn.turned !== null && room > 0 && widthOf(drawn.written) > room && widthOf(drawn.turned) < widthOf(drawn.written);
        const svg = useTurned ? drawn.turned : drawn.written;
        const template = document.createElement('template');
        template.innerHTML = svg;
        finish(template.content.firstElementChild, useTurned ? 'wk-diagram-tb' : 'wk-diagram');
        const figure = document.getElementById('figure');
        figure.replaceChildren(template.content);
        const box = figure.firstElementChild.getBoundingClientRect();
        return [Math.ceil(box.width), Math.ceil(box.height)];
        // wiki diagram drawing: to here
        """#

    /// A diagram's web view: a page of its own, its data kept nowhere, and the Mermaid build in it.
    static func configuration() -> WKWebViewConfiguration {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        if let mermaid { configuration.userContentController.addUserScript(mermaid) }
        return configuration
    }
}

/// What a diagram's web view does: load its own page and nothing after it, draw the diagram once the page is there,
/// and draw it again when the theme or the room changes, or the page's process was taken back.
@MainActor
private final class WikiDiagramDrawer: NSObject, WKNavigationDelegate {
    private struct Drawing: Equatable {
        let source: String
        let dark: Bool
        let room: CGFloat
    }

    private var wanted = Drawing(source: "", dark: false, room: 0)
    private var drawn: (CGSize?) -> Void = { _ in }
    /// Its own page went through: every navigation after it is refused.
    private var pageLetThrough = false
    private var loaded = false
    /// The drawing last asked of the page; an answer counts only while its drawing is still the last one.
    private var asked: Drawing?

    func start(_ view: WKWebView) {
        view.navigationDelegate = self
        load(view)
    }

    func update(_ view: WKWebView, source: String, dark: Bool, room: CGFloat, drawn: @escaping (CGSize?) -> Void) {
        wanted = Drawing(source: source, dark: dark, room: room)
        self.drawn = drawn
        draw(view)
    }

    private func load(_ view: WKWebView) {
        pageLetThrough = false
        loaded = false
        asked = nil
        view.loadHTMLString(WikiDiagramPage.html, baseURL: nil)
    }

    private func draw(_ view: WKWebView) {
        guard loaded, asked != wanted else { return }
        let drawing = wanted
        asked = drawing
        // WebKit wraps the body as `async function(...) { body }` with no line break before the brace, so the drawing's
        // closing `// ... to here` comment would swallow it: every diagram fails to parse and shows as code.
        view.callAsyncJavaScript(WikiDiagramPage.draw + "\n", arguments: ["source": drawing.source, "dark": drawing.dark, "room": Double(drawing.room)],
                                 in: nil, in: .page) { [weak self] result in
            guard let self, self.asked == drawing else { return }
            guard case .success(let value) = result, let size = value as? [NSNumber], size.count == 2 else {
                return self.drawn(nil)
            }
            self.drawn(CGSize(width: size[0].doubleValue, height: size[1].doubleValue))
        }
    }

    func webView(_ webView: WKWebView, decidePolicyFor navigationAction: WKNavigationAction,
                 decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        decisionHandler(pageLetThrough ? .cancel : .allow)
        pageLetThrough = true
    }

    func webView(_ webView: WKWebView, didFinish navigation: WKNavigation!) {
        loaded = true
        draw(webView)
    }

    func webView(_ webView: WKWebView, didFailProvisionalNavigation navigation: WKNavigation!, withError error: Error) {
        if !loaded { drawn(nil) }
    }

    func webView(_ webView: WKWebView, didFail navigation: WKNavigation!, withError error: Error) {
        if !loaded { drawn(nil) }
    }

    /// The system took the page's process back (memory, the app in the background): load the page and draw again.
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        load(webView)
    }
}

#if os(iOS)
private struct WikiDiagramWeb: UIViewRepresentable {
    let source: String
    let dark: Bool
    let room: CGFloat
    let drawn: (CGSize?) -> Void

    func makeCoordinator() -> WikiDiagramDrawer { WikiDiagramDrawer() }

    func makeUIView(context: Context) -> WKWebView {
        let view = WKWebView(frame: .zero, configuration: WikiDiagramPage.configuration())
        // A picture: the page's scroll views take the touches.
        view.isUserInteractionEnabled = false
        view.isOpaque = false
        view.backgroundColor = .clear
        view.scrollView.backgroundColor = .clear
        view.scrollView.isScrollEnabled = false
        view.scrollView.contentInsetAdjustmentBehavior = .never
        context.coordinator.start(view)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.update(view, source: source, dark: dark, room: room, drawn: drawn)
    }
}
#elseif os(macOS)
private struct WikiDiagramWeb: NSViewRepresentable {
    let source: String
    let dark: Bool
    let room: CGFloat
    let drawn: (CGSize?) -> Void

    func makeCoordinator() -> WikiDiagramDrawer { WikiDiagramDrawer() }

    func makeNSView(context: Context) -> WKWebView {
        let view = WikiDiagramPicture(frame: .zero, configuration: WikiDiagramPage.configuration())
        // Transparent, over the figure's own fill (WKWebView's `_setDrawsBackground:`, which KVC reaches).
        view.setValue(false, forKey: "drawsBackground")
        context.coordinator.start(view)
        return view
    }

    func updateNSView(_ view: WKWebView, context: Context) {
        context.coordinator.update(view, source: source, dark: dark, room: room, drawn: drawn)
    }
}

/// A web view that is a picture: clicks, hovers, menus, and wheel events all pass through it so
/// the enclosing `HorizontalScrollView` routes vertical wheels to the page and sideways scrolls to
/// the figure (across both the diagram itself and its surrounding margins).
private final class WikiDiagramPicture: WKWebView {
    override func hitTest(_ point: NSPoint) -> NSView? { nil }
}
#endif
