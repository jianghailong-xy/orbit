import SwiftUI
import WebKit
import OrbitKit
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

/// Renders an HTML document in an isolated `WKWebView`, keeping parity with web's HTML previews:
/// - Conversation files (`allowsScripts: true`) match web's `HtmlFrame` (`sandbox="allow-scripts"`):
///   inline scripts run (so script-built mock boards render) in a non-persistent opaque `about:blank`
///   context with no access to Orbit credentials, no native script bridge, and no external navigation,
///   form submission, or popups.
/// - Drive files (`allowsScripts: false`) match web's `DriveViewer` `HtmlPage` (`sandbox=""`).
struct HTMLPreviewWebView: View {
    let html: String
    var allowsScripts: Bool = true

    var body: some View {
        HTMLPreviewWebRepresentable(html: html, allowsScripts: allowsScripts)
            .background(Color.white)
            .accessibilityIdentifier("html-preview-webview")
    }
}

@MainActor
private final class HTMLPreviewCoordinator: NSObject, WKNavigationDelegate, WKUIDelegate {
    private var loadedHTML: String?
    private var allowsScripts: Bool
    private var initialLoadAllowed = false

    init(allowsScripts: Bool) {
        self.allowsScripts = allowsScripts
    }

    static func configuration(allowsScripts: Bool) -> WKWebViewConfiguration {
        let configuration = WKWebViewConfiguration()
        configuration.websiteDataStore = .nonPersistent()
        configuration.defaultWebpagePreferences.allowsContentJavaScript = allowsScripts
        #if os(iOS)
        configuration.allowsInlineMediaPlayback = true
        configuration.ignoresViewportScaleLimits = true
        #endif
        return configuration
    }

    func loadIfNeeded(into webView: WKWebView, html: String, allowsScripts: Bool) {
        guard loadedHTML != html || self.allowsScripts != allowsScripts else { return }
        loadedHTML = html
        self.allowsScripts = allowsScripts
        webView.configuration.defaultWebpagePreferences.allowsContentJavaScript = allowsScripts
        initialLoadAllowed = false
        webView.loadHTMLString(html, baseURL: nil)
    }

    func webView(
        _ webView: WKWebView,
        decidePolicyFor navigationAction: WKNavigationAction,
        preferences: WKWebpagePreferences,
        decisionHandler: @escaping (WKNavigationActionPolicy, WKWebpagePreferences) -> Void
    ) {
        preferences.allowsContentJavaScript = allowsScripts
        guard let targetFrame = navigationAction.targetFrame else {
            decisionHandler(.cancel, preferences)
            return
        }
        let isForm = navigationAction.navigationType == .formSubmitted
            || navigationAction.navigationType == .formResubmitted
        let allowed = HTMLPreviewPolicy.allowsNavigation(
            url: navigationAction.request.url,
            isMainFrame: targetFrame.isMainFrame,
            isFormSubmission: isForm,
            initialLoadAllowed: initialLoadAllowed
        )
        if allowed, targetFrame.isMainFrame, !initialLoadAllowed {
            initialLoadAllowed = true
        }
        decisionHandler(allowed ? .allow : .cancel, preferences)
    }

    func webView(
        _ webView: WKWebView,
        createWebViewWith configuration: WKWebViewConfiguration,
        for navigationAction: WKNavigationAction,
        windowFeatures: WKWindowFeatures
    ) -> WKWebView? {
        nil
    }

    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) {
        guard let html = loadedHTML else { return }
        initialLoadAllowed = false
        webView.loadHTMLString(html, baseURL: nil)
    }
}

#if os(iOS)
private struct HTMLPreviewWebRepresentable: UIViewRepresentable {
    let html: String
    let allowsScripts: Bool

    func makeCoordinator() -> HTMLPreviewCoordinator {
        HTMLPreviewCoordinator(allowsScripts: allowsScripts)
    }

    func makeUIView(context: Context) -> WKWebView {
        let view = WKWebView(frame: .zero, configuration: HTMLPreviewCoordinator.configuration(allowsScripts: allowsScripts))
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.isOpaque = true
        view.backgroundColor = .white
        view.scrollView.backgroundColor = .white
        view.scrollView.contentInsetAdjustmentBehavior = .automatic
        view.allowsBackForwardNavigationGestures = false
        view.allowsLinkPreview = false
        context.coordinator.loadIfNeeded(into: view, html: html, allowsScripts: allowsScripts)
        return view
    }

    func updateUIView(_ view: WKWebView, context: Context) {
        context.coordinator.loadIfNeeded(into: view, html: html, allowsScripts: allowsScripts)
    }
}
#elseif os(macOS)
private struct HTMLPreviewWebRepresentable: NSViewRepresentable {
    let html: String
    let allowsScripts: Bool

    func makeCoordinator() -> HTMLPreviewCoordinator {
        HTMLPreviewCoordinator(allowsScripts: allowsScripts)
    }

    func makeNSView(context: Context) -> WKWebView {
        let view = WKWebView(frame: .zero, configuration: HTMLPreviewCoordinator.configuration(allowsScripts: allowsScripts))
        view.navigationDelegate = context.coordinator
        view.uiDelegate = context.coordinator
        view.allowsBackForwardNavigationGestures = false
        view.allowsMagnification = true
        view.allowsLinkPreview = false
        context.coordinator.loadIfNeeded(into: view, html: html, allowsScripts: allowsScripts)
        return view
    }

    func updateNSView(_ view: WKWebView, context: Context) {
        context.coordinator.loadIfNeeded(into: view, html: html, allowsScripts: allowsScripts)
    }
}
#endif
