import UIKit
import WebKit

/// The editor disables WKWebView's scroll gestures. Forward indirect pinches
/// to the PDF reader's existing WebKit zoom handler, never the outer page.
@MainActor final class PDFTrackpadPinch: UIPinchGestureRecognizer {
    init(webView: WKWebView) {
        super.init(target: nil, action: nil)
        addTarget(self, action: #selector(forwardPinch))
        webView.addGestureRecognizer(self)
    }

    override func shouldReceive(_ event: UIEvent) -> Bool {
        event.type == .transform && super.shouldReceive(event)
    }

    @objc private func forwardPinch() {
        guard let web = view as? WKWebView else { return }
        let phase: String
        switch state {
        case .began: phase = "gesturestart"
        case .changed: phase = "gesturechange"
        case .ended, .cancelled: phase = "gestureend"
        default: return
        }
        let point = location(in: web)
        // Hit-test once. The preview disables pointer events on page content
        // and a pinch must stay with its original pane until it ends.
        web.callAsyncJavaScript("""
            if (phase === "gesturestart") {
                window.__memnoterPinchTarget = document.elementFromPoint(x, y)?.closest(".pdf-viewport");
            }
            const target = window.__memnoterPinchTarget;
            if (phase === "gestureend") delete window.__memnoterPinchTarget;
            if (!target?.isConnected) return;
            const event = new Event(phase, {cancelable: true});
            Object.assign(event, {clientX: x, clientY: y, scale});
            target.dispatchEvent(event);
            """, arguments: ["phase": phase, "scale": scale, "x": point.x, "y": point.y],
            in: nil, in: .page, completionHandler: nil)
    }
}
