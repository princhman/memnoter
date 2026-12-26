// The native half Safari asks every web extension for. Memnoter's sends no
// native messages: it talks to the app through the localhost bridge.
import Foundation

@objc(SafariWebExtensionHandler)
final class SafariWebExtensionHandler: NSObject, NSExtensionRequestHandling {
    func beginRequest(with context: NSExtensionContext) {
        context.completeRequest(returningItems: [], completionHandler: nil)
    }
}
