import Foundation

/// Downloads one TeX Live package archive for the in-browser LaTeX engine.
/// TeX Live mirrors do not allow cross-origin reads from the web view, so the
/// editor asks for a package by name. Only that name reaches the network, and
/// only the desktop's pinned TeX Live 2025 frozen mirrors are contacted. The
/// editor checks every archive against its pinned SHA-512 before use.
enum TexArchives {
    static let mirrors = [
        "https://ftp.math.utah.edu/pub/tex/historic/systems/texlive/2025/tlnet-final",
        "https://ftp.tu-chemnitz.de/pub/tug/historic/systems/texlive/2025/tlnet-final",
    ]
    static let maximumBytes = 16 * 1024 * 1024

    private final class PinnedMirror: NSObject, URLSessionTaskDelegate {
        func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                        newRequest request: URLRequest, completionHandler: @escaping @Sendable (URLRequest?) -> Void) {
            completionHandler(nil)
        }
    }

    private static let session: URLSession = {
        let configuration = URLSessionConfiguration.ephemeral
        configuration.httpCookieStorage = nil
        configuration.httpShouldSetCookies = false
        configuration.urlCredentialStorage = nil
        configuration.urlCache = nil
        configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
        configuration.timeoutIntervalForRequest = 30
        configuration.timeoutIntervalForResource = 180
        return URLSession(configuration: configuration, delegate: PinnedMirror(), delegateQueue: nil)
    }()

    static func validName(_ name: String) -> Bool {
        guard (1...100).contains(name.utf8.count), let first = name.unicodeScalars.first,
              CharacterSet.alphanumerics.contains(first) else { return false }
        return name.unicodeScalars.allSatisfy { $0.isASCII && (CharacterSet.alphanumerics.contains($0) || "-_+.".unicodeScalars.contains($0)) }
            && !name.contains("..")
    }

    /// Returns `{"base64": …}` for the bridge.
    static func download(name: String?, maxBytes: Int?, mirror: String?) async throws -> String {
        guard let name, validName(name), let mirror, mirrors.contains(mirror) else { throw URLError(.badURL) }
        let limit = min(max(maxBytes ?? maximumBytes, 0), maximumBytes)
        guard let url = URL(string: "\(mirror)/archive/\(name).tar.xz") else { throw URLError(.badURL) }
        var request = URLRequest(url: url)
        request.httpShouldHandleCookies = false
        try Task.checkCancellation()
        let (bytes, response) = try await session.bytes(for: request)
        defer { bytes.task.cancel() }
        guard let http = response as? HTTPURLResponse, http.statusCode == 200 else { throw URLError(.badServerResponse) }
        if http.expectedContentLength > Int64(limit) { throw URLError(.dataLengthExceedsMaximum) }
        var data = Data()
        data.reserveCapacity(max(0, Int(min(http.expectedContentLength, Int64(limit)))))
        for try await byte in bytes {
            if data.count % 16384 == 0 { try Task.checkCancellation() }
            data.append(byte)
            if data.count > limit { throw URLError(.dataLengthExceedsMaximum) }
        }
        let reply = try JSONSerialization.data(withJSONObject: ["base64": data.base64EncodedString()])
        return String(decoding: reply, as: UTF8.self)
    }
}
