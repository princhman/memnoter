import SwiftUI
import UIKit

// "Contact us". Only what the user typed or attached is sent, with the app
// version and system. Matches apps/shared-ui/src/lib/feedback.ts.

enum FeedbackLimits {
    static let message = 5000
    static let email = 254
    static let screenshot = 5_000_000
    static let video = 50 * 1024 * 1024
}

struct FeedbackScreenshot: Sendable {
    let id = UUID()
    let type: String
    let data: Data
}

struct FeedbackVideo: Equatable, Sendable {
    let type: String
    /// A copy this draft owns.
    let url: URL
    let size: Int
}

enum FeedbackAttachment: Sendable {
    case screenshot(FeedbackScreenshot)
    case video(FeedbackVideo)
}

struct FeedbackDraft: Sendable {
    var message = ""
    /// Nil until the user edits or clears it, and the default fills the field.
    var email: String?
    var screenshot: FeedbackScreenshot?
    var video: FeedbackVideo?
    /// The server has everything but the video, which is all that is left to send.
    var reported = false
}

struct FeedbackApp: Sendable {
    let version: String
    let platform: String

    @MainActor static var current: FeedbackApp {
        FeedbackApp(version: Bundle.main.object(forInfoDictionaryKey: "CFBundleShortVersionString") as? String ?? "unknown",
                    platform: UIDevice.current.userInterfaceIdiom == .pad ? "iPadOS" : "iOS")
    }
}

enum FeedbackOutcome: Equatable {
    case sent, notSent, videoNotSent
}

protocol FeedbackTransport: Sendable {
    func post(_ request: URLRequest) async throws -> (Data, URLResponse)
    /// Streams the file, reporting how many bytes have gone.
    func put(_ request: URLRequest, file: URL, sent: @escaping @Sendable (Int64) -> Void) async throws -> (Data, URLResponse)
}

struct FeedbackURLTransport: FeedbackTransport {
    var session = URLSession.shared

    func post(_ request: URLRequest) async throws -> (Data, URLResponse) {
        try await session.data(for: request)
    }

    func put(_ request: URLRequest, file: URL, sent: @escaping @Sendable (Int64) -> Void) async throws -> (Data, URLResponse) {
        try await session.upload(for: request, fromFile: file, delegate: FeedbackUploadProgress(sent: sent))
    }
}

private final class FeedbackUploadProgress: NSObject, URLSessionTaskDelegate {
    private let sent: @Sendable (Int64) -> Void

    init(sent: @escaping @Sendable (Int64) -> Void) { self.sent = sent }

    func urlSession(_ session: URLSession, task: URLSessionTask, didSendBodyData bytesSent: Int64,
                    totalBytesSent: Int64, totalBytesExpectedToSend: Int64) {
        sent(totalBytesSent)
    }
}

/// The draft and its delivery. It lives as long as the app, so closing the
/// sheet keeps what was written; quitting the app does not.
@MainActor @Observable final class FeedbackModel {
    static let videoFailedText = "Your message was sent, but the video didn't upload."
    static let emailKey = "feedbackEmail"

    nonisolated static var defaultEndpoint: URL {
        #if DEBUG
        // Lets a Debug run talk to a local server instead of the real one.
        if let value = ProcessInfo.processInfo.environment["MEMNOTER_FEEDBACK_URL"], let url = URL(string: value) {
            return url
        }
        #endif
        return URL(string: "https://feedback.memnoter.com/api/feedback")!
    }

    var draft = FeedbackDraft()
    var attachmentProblem: String?
    /// How the last send ended, for whichever screen is in front to announce.
    var outcome: FeedbackOutcome?
    private(set) var sending = false
    /// How much of the video is up, from 0 to 1, while it uploads.
    private(set) var progress: Double?
    /// Why the last attempt failed. Once reported, why the video did, and possibly empty.
    private(set) var error: String?
    /// Attachments still being read.
    private(set) var loading = 0

    private struct Content: Equatable {
        let message: String
        let email: String
        let screenshot: Data?
    }

    /// What the last attempt sent, under which id, so that an unchanged retry is not a second message.
    @ObservationIgnored private var attempt: (id: String, content: Content)?
    @ObservationIgnored private var cancelled = false
    @ObservationIgnored private var stalled = false
    @ObservationIgnored private var transfer: Task<(Data, URLResponse), Error>?
    @ObservationIgnored private var watchdog: Task<Void, Never>?
    private let preferences: UserDefaults
    private let transport: any FeedbackTransport
    private let endpoint: URL

    init(preferences: UserDefaults, transport: any FeedbackTransport = FeedbackURLTransport(),
         endpoint: URL = FeedbackModel.defaultEndpoint) {
        self.preferences = preferences
        self.transport = transport
        self.endpoint = endpoint
    }

    var locked: Bool { sending || draft.reported }
    /// The message is with the server, and only the video is still to go.
    var videoFailed: Bool { draft.reported && !sending }
    var canSend: Bool { !sending && loading == 0 && !trimmedMessage.isEmpty }
    private var trimmedMessage: String { draft.message.trimmingCharacters(in: .whitespacesAndNewlines) }

    /// The sync account's address, else the one last sent with from this device.
    func defaultEmail(account: String?) -> String {
        if let account, !account.isEmpty { return account }
        return preferences.string(forKey: Self.emailKey) ?? ""
    }

    func email(account: String?) -> String {
        draft.email ?? defaultEmail(account: account)
    }

    func editEmail(_ value: String, account: String?) {
        // A field may write back what it shows, which must not fix the default in place.
        guard value != email(account: account) else { return }
        draft.email = String(value.prefix(FeedbackLimits.email))
    }

    func attach(_ load: @MainActor () async throws -> FeedbackAttachment) async {
        guard !locked else { return }
        attachmentProblem = nil
        loading += 1
        defer { loading -= 1 }
        do {
            let attachment = try await load()
            guard !locked else { return }
            switch attachment {
            case .screenshot(let screenshot):
                draft.screenshot = screenshot
            case .video(let video):
                FeedbackFiles.remove(draft.video?.url)
                draft.video = video
            }
        } catch {
            attachmentProblem = error.localizedDescription
        }
    }

    func removeScreenshot() {
        guard !locked else { return }
        draft.screenshot = nil
    }

    func removeVideo() {
        guard !sending else { return }
        // After the message is sent, removing the video starts a new one.
        if draft.reported { return reset() }
        FeedbackFiles.remove(draft.video?.url)
        draft.video = nil
    }

    /// Stops a video from uploading. A message on its way still arrives, without it.
    func cancelVideoUpload() {
        guard sending else { return }
        cancelled = true
        transfer?.cancel()
    }

    /// Sends the message, then its video. A retry after the message arrived sends the video alone.
    /// A failure keeps the draft.
    func send(account: String?, app: FeedbackApp) async {
        guard canSend else { return }
        let message = trimmedMessage
        let email = self.email(account: account).trimmingCharacters(in: .whitespacesAndNewlines)
        outcome = nil
        attachmentProblem = nil
        if !draft.reported {
            if message.utf16.count > FeedbackLimits.message {
                error = "Shorten the message to \(FeedbackLimits.message.formatted()) characters. It has \(message.utf16.count.formatted())."
                return
            }
            if !email.isEmpty && email.wholeMatch(of: /[^\s@]+@[^\s@]+/) == nil {
                error = "Check the email address, or remove it."
                return
            }
        }
        let content = Content(message: message, email: email, screenshot: draft.screenshot?.data)
        // A changed message takes a new id: the server may already have the old one and drop the
        // change, which is worse than a rare duplicate. The video is not part of what is compared.
        let unchanged = attempt.flatMap { draft.reported || $0.content == content ? $0.id : nil }
        let id = unchanged ?? UUID().uuidString.lowercased()
        attempt = (id, content)
        sending = true
        error = nil
        cancelled = false
        stalled = false

        if !draft.reported {
            if let problem = await post(id: id, content: content, app: app) {
                return fail(problem, as: .notSent)
            }
            if !email.isEmpty { preferences.set(email, forKey: Self.emailKey) }
        }
        if let video = draft.video {
            draft.reported = true
            // The field now shows what was sent, whatever the default becomes.
            draft.email = email
            progress = 0
            if let problem = await upload(id: id, video: video) {
                return fail(problem, as: .videoNotSent)
            }
        }
        sending = false
        progress = nil
        reset()
        outcome = .sent
    }

    /// The draft as an email, for when sending does not work.
    func emailURL(account: String?, app: FeedbackApp) -> URL? {
        let files = [draft.screenshot == nil ? nil : "screenshot", draft.video == nil ? nil : "video"]
            .compactMap { $0 }.joined(separator: " and ")
        let attach = files.isEmpty ? "" : "(Please add your \(files) to this email.)\n\n"
        let body = "\(trimmedMessage)\n\n\(attach)---\nMemnoter \(app.version) on \(app.platform)"
        let unreserved = CharacterSet(charactersIn: "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_.!~*'()")
        guard let encoded = body.addingPercentEncoding(withAllowedCharacters: unreserved) else { return nil }
        return URL(string: "mailto:hello@memnoter.com?subject=Memnoter&body=\(encoded)")
    }

    private func reset() {
        FeedbackFiles.remove(draft.video?.url)
        draft = FeedbackDraft()
        attempt = nil
        error = nil
    }

    private func fail(_ problem: String, as result: FeedbackOutcome) {
        sending = false
        progress = nil
        error = problem
        outcome = result
    }

    /// Why the message was not saved, or nil once it is.
    private func post(id: String, content: Content, app: FeedbackApp) async -> String? {
        var body: [String: Any] = [
            "id": id, "message": content.message,
            "app": ["version": String(app.version.prefix(40)), "platform": app.platform],
        ]
        if !content.email.isEmpty { body["email"] = content.email }
        if let screenshot = draft.screenshot {
            body["screenshot"] = ["type": screenshot.type, "data": screenshot.data.base64EncodedString()]
        }
        var request = URLRequest(url: endpoint)
        request.httpMethod = "POST"
        request.httpShouldHandleCookies = false
        request.timeoutInterval = draft.screenshot == nil ? 20 : 60
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        do {
            request.httpBody = try JSONSerialization.data(withJSONObject: body)
            let (data, response) = try await transport.post(request)
            if Self.accepted(data, response) { return nil }
            // Anything else, such as a sign-in page on public Wi-Fi, has not saved it.
            return Self.serverProblem(data) ?? "Could not send. Try again later."
        } catch {
            return Self.isOffline(error) ? "You are offline." : "Could not send. Check your connection."
        }
    }

    /// Why the video did not upload, or nil once it has.
    private func upload(id: String, video: FeedbackVideo) async -> String? {
        // Closed while the message was on its way.
        if cancelled { return "" }
        var request = URLRequest(url: endpoint.appendingPathComponent(id).appendingPathComponent("video"))
        request.httpMethod = "PUT"
        request.httpShouldHandleCookies = false
        // The watchdog below decides when it has stalled.
        request.timeoutInterval = 90
        request.setValue(video.type, forHTTPHeaderField: "Content-Type")
        let transport = self.transport
        let started = Task { [request] in
            try await transport.put(request, file: video.url) { bytes in
                Task { @MainActor in self.uploaded(bytes, of: video.size) }
            }
        }
        transfer = started
        wait(for: .seconds(30))
        defer {
            watchdog?.cancel()
            transfer = nil
        }
        do {
            let (data, response) = try await started.value
            if Self.accepted(data, response) { return nil }
            return Self.serverProblem(data) ?? ""
        } catch {
            if cancelled { return "" }
            if stalled { return "The upload stalled." }
            return Self.isOffline(error) ? "You are offline." : "Check your connection."
        }
    }

    private func uploaded(_ bytes: Int64, of size: Int) {
        guard transfer != nil else { return }
        progress = max(progress ?? 0, min(1, Double(bytes) / Double(max(size, 1))))
        // The server still has to store it before it answers.
        wait(for: .seconds(bytes >= size ? 60 : 30))
    }

    /// No limit on the whole upload, only on how long it may make no progress.
    private func wait(for limit: Duration) {
        watchdog?.cancel()
        watchdog = Task {
            do { try await Task.sleep(for: limit) } catch { return }
            stalled = true
            transfer?.cancel()
        }
    }

    private static func accepted(_ data: Data, _ response: URLResponse) -> Bool {
        (response as? HTTPURLResponse)?.statusCode == 201 && answer(data)?["ok"] as? Bool == true
    }

    private static func serverProblem(_ data: Data) -> String? {
        guard let problem = answer(data)?["error"] as? String, !problem.isEmpty else { return nil }
        return problem
    }

    private static func answer(_ data: Data) -> [String: Any]? {
        (try? JSONSerialization.jsonObject(with: data)) as? [String: Any]
    }

    private static func isOffline(_ error: Error) -> Bool {
        (error as? URLError)?.code == .notConnectedToInternet
    }
}
