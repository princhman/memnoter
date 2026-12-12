import XCTest
import Security
@testable import Memnoter
final class CoreClientTests: XCTestCase {
    func testSwiftJSONAcrossRealFFI() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let client = try await CoreClient.open(directory)
        let moduleId: String = try await client.call("create_module", NameArgs(name: "日本語 \"Study\""))
        try await client.write("rename_module", RenameArgs(moduleId: moduleId, name: "Renamed"))
        try await client.write("set_module_numbering", NumberingArgs(moduleId: moduleId, enabled: false))
        let file: SavedFile = try await client.call("save_file", FileArgs(moduleId: moduleId, bytes: [0, 128, 255], mimeType: "image/png"))
        XCTAssertFalse(file.id.isEmpty)
        let reopened = try await CoreClient.open(directory)
        let modules: [NoteModule] = try await reopened.call("modules", Empty())
        XCTAssertEqual(modules.first?.name, "Renamed")
        XCTAssertEqual(modules.first?.heading_numbering, false)
        do { _ = try await client.raw("missing"); XCTFail("Unknown commands must reject") }
        catch { XCTAssertTrue(String(describing: error).contains("Unknown command")) }
    }
}

/// Probe the platform directly so only missing simulator entitlements skip.
private func requireKeychainAccess() throws {
    let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword,
        kSecAttrService as String: "memnoter.tests.probe.\(UUID().uuidString)",
        kSecAttrAccount as String: "probe", kSecValueData as String: Data([1])]
    let status = SecItemAdd(query as CFDictionary, nil)
    defer { SecItemDelete(query as CFDictionary) }
    if status == errSecMissingEntitlement {
        throw XCTSkip("Keychain unavailable: errSecMissingEntitlement (-34018). Run simulator tests with signing enabled or on a signed device for real Keychain coverage.")
    }
    XCTAssertEqual(status, errSecSuccess, "Unexpected Keychain probe failure")
}

final class SyncStorageTests: XCTestCase {
    func testKeychainSurvivesNewStoreAndDeletesOnlyItsAccount() throws {
        try requireKeychainAccess()
        let store = SyncKeychain(service: "memnoter.tests.\(UUID().uuidString)")
        defer { try? store.delete() }
        XCTAssertNil(try store.load())
        let account = SyncAccount(server: "https://example.com", email: "a@example.com", userId: "a", token: "secret", key: [UInt8](repeating: 17, count: 32))
        try store.save(account)
        var attributes: CFTypeRef?
        let query: [String: Any] = [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: store.service, kSecReturnAttributes as String: true]
        XCTAssertEqual(SecItemCopyMatching(query as CFDictionary, &attributes), errSecSuccess)
        XCTAssertEqual((attributes as? [String: Any])?[kSecAttrAccessible as String] as? String, kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly as String)
        XCTAssertEqual(try SyncKeychain(service: store.service).load()?.token, "secret")
        let renewed = SyncAccount(server: account.server, email: account.email, userId: account.userId, token: "renewed", key: account.key)
        try store.save(renewed)
        XCTAssertEqual(try store.load()?.token, "renewed")
        XCTAssertEqual(try store.load()?.key, account.key)
        try store.delete()
        XCTAssertNil(try store.load())
    }
}

private func syncProtocolFixture() -> [String: Any] {
    let url = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent().appendingPathComponent("sync/test/fixtures/protocol.json")
    return try! JSONSerialization.jsonObject(with: Data(contentsOf: url)) as! [String: Any]
}

private final class AuthServer: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let fixture = syncProtocolFixture()
        let paths = fixture["paths"] as! [String: String]
        let responses = fixture["httpFixtures"] as! [String: Any]
        let verified = request.url?.path == paths["authVerify"]
        let authorized = request.value(forHTTPHeaderField: "Authorization") == "Bearer test-token"
        let status = verified || authorized ? 200 : 401
        let body = try! JSONSerialization.data(withJSONObject: responses[verified ? "verify" : authorized ? "newKey" : "expired"]!)
        client?.urlProtocol(self, didReceive: HTTPURLResponse(url: request.url!, statusCode: status, httpVersion: nil, headerFields: ["Content-Type": "application/json"])!, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: body); client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}
final class SyncTransportTests: XCTestCase {
    @MainActor func testSignInCarriesBearerTokenAndSurfacesServerFailure() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let core = try await CoreClient.open(directory)
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [AuthServer.self]
        let session = URLSession(configuration: config); defer { session.invalidateAndCancel() }
        let sync = SyncClient(core: core, session: session)
        let (token, user, isNew) = try await sync.signIn(server: "https://mock.local", email: "a@example.com", code: "123456")
        XCTAssertEqual(token, "test-token"); XCTAssertEqual(user, "user"); XCTAssertTrue(isNew)
        do { _ = try await sync.api("https://mock.local", "/v1/key", token: "expired"); XCTFail("401 must reject") }
        catch { XCTAssertEqual(error.localizedDescription, "Sign in again") }
    }
}

final class NativeSyncEndToEndTests: XCTestCase {
    /// scripts/check-ios.sh owns the Worker. No real account/data is used.
    @MainActor func testTwoNativeDatabasesMergeConcurrentYjsEdits() async throws {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 3
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        _ = try await session.data(from: URL(string: "http://localhost:8787")!)
        try requireKeychainAccess()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let a = try await CoreClient.open(root.appendingPathComponent("a"))
        let b = try await CoreClient.open(root.appendingPathComponent("b"))
        let ka = SyncKeychain(service: "sync.e2e.a.\(UUID().uuidString)")
        let kb = SyncKeychain(service: "sync.e2e.b.\(UUID().uuidString)")
        defer { try? ka.delete(); try? kb.delete() }
        let sa = SyncClient(core: a, session: session, keychain: ka)
        let sb = SyncClient(core: b, session: session, keychain: kb)
        defer { sa.stop(); sb.stop() }
        let email = "native-\(UUID().uuidString)@example.com"
        let server = "http://localhost:8787"
        let start = try await sa.api(server, "/v1/auth/start", method: "POST", body: ["email": email])
        let code = try XCTUnwrap(start["devCode"] as? String)
        let (token, user, _) = try await sa.signIn(server: server, email: email, code: code)
        try await sa.unlock(server: server, email: email, token: token, user: user, passphrase: "native sync test passphrase")
        try await sb.unlock(server: server, email: email, token: token, user: user, passphrase: "native sync test passphrase")
        let module: String = try await a.call("create_module", NameArgs(name: "Native E2E"))
        sa.nudge()
        try await eventually {
            let modules: [NoteModule] = try await b.call("modules", Empty())
            return modules.contains { $0.id == module }
        }
        sa.pause(); sb.pause()
        // Independent Yjs clients 1 and 2 insert into the same default-fragment paragraph.
        let ua: [UInt8] = [2,2,3,0,7,1,7,100,101,102,97,117,108,116,3,9,112,97,114,97,103,114,97,112,104,7,0,3,0,6,1,1,0,4,0,3,1,5,97,108,112,104,97,0]
        let ub: [UInt8] = [2,2,3,0,7,1,7,100,101,102,97,117,108,116,3,9,112,97,114,97,103,114,97,112,104,7,0,3,0,6,1,2,0,4,0,3,1,4,98,101,116,97,0]
        _ = try await sa.command("add_update", ["moduleId": module, "bytes": ua])
        _ = try await sb.command("add_update", ["moduleId": module, "bytes": ub])
        sa.resume(); sb.resume()
        try await eventually {
            let ga = try await sa.command("sync_status") as? [String: Any] ?? [:]
            let gb = try await sb.command("sync_status") as? [String: Any] ?? [:]
            let xa = try await sa.command("sync_snapshot", ["doc": module, "generation": ga["generation"] ?? ""]) as? [UInt8]
            let xb = try await sb.command("sync_snapshot", ["doc": module, "generation": gb["generation"] ?? ""]) as? [UInt8]
            let expected: [UInt8] = [3,2,3,0,7,1,7,100,101,102,97,117,108,116,3,9,112,97,114,97,103,114,97,112,104,7,0,3,0,6,1,2,0,4,0,3,1,4,98,101,116,97,1,1,0,4,0,3,1,5,97,108,112,104,97,0]
            return xa == expected && xb == expected && sa.pending == 0 && sb.pending == 0
        }
        try await sa.signOut()
        let modules: [NoteModule] = try await a.call("modules", Empty())
        XCTAssertTrue(modules.contains { $0.id == module }, "Signing out retains local notes")
        XCTAssertNil(try ka.load())
    }
    @MainActor private func eventually(_ predicate: () async throws -> Bool) async throws {
        for _ in 0..<100 {
            if try await predicate() { return }
            try await Task.sleep(for: .milliseconds(200))
        }
        XCTFail("Native clients did not converge within 20 seconds")
    }
}

private final class UpdateGateServer: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let version = syncProtocolFixture()["version"] as! Int
        let valid = request.value(forHTTPHeaderField: "Authorization") == "Bearer token"
            && request.value(forHTTPHeaderField: "X-Memnoter-Protocol-Version") == String(version)
        let response = HTTPURLResponse(url: request.url!, statusCode: valid ? 426 : 400, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data("{\"error\":\"Please update Memnoter to keep syncing\"}".utf8))
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

final class UpdateNoticeTests: XCTestCase {
    func testRequiredNoticeOverridesOptionalDismissalAndNeverReopens() {
        var state = UpdateNoticePresentation()
        XCTAssertEqual(state.next(required: false, availableVersion: "2.0", dismissedVersion: nil,
                                  lastOptionalShown: 0, now: 90_000), .optionalUpdate)
        XCTAssertEqual(state.next(required: true, availableVersion: "2.0", dismissedVersion: "2.0",
                                  lastOptionalShown: 90_000, now: 90_001), .requiredUpdate)
        for required in [true, false, true] {
            XCTAssertNil(state.next(required: required, availableVersion: "3.0", dismissedVersion: nil,
                                    lastOptionalShown: 0, now: 200_000))
        }
    }

    func testOptionalNoticeRespectsDismissedVersionAndDailyThrottle() {
        var state = UpdateNoticePresentation()
        XCTAssertNil(state.next(required: false, availableVersion: "2.0", dismissedVersion: "2.0",
                                lastOptionalShown: 0, now: 90_000))
        XCTAssertNil(state.next(required: false, availableVersion: "3.0", dismissedVersion: "2.0",
                                lastOptionalShown: 90_000, now: 90_001))
        XCTAssertEqual(state.next(required: false, availableVersion: "3.0", dismissedVersion: "2.0",
                                  lastOptionalShown: 90_000, now: 176_400), .optionalUpdate)
        XCTAssertNil(state.next(required: false, availableVersion: "4.0", dismissedVersion: nil,
                                lastOptionalShown: 0, now: 300_000))
    }

    @MainActor func testFileAndBlobRefusalsRequireUpdate() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let core = try await CoreClient.open(directory)
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [UpdateGateServer.self]
        let session = URLSession(configuration: config); defer { session.invalidateAndCancel() }
        for (path, method) in [("/v1/files/id", "DELETE"), ("/v1/files/id", "GET"), ("/v1/blobs/id", "PUT")] {
            let sync = SyncClient(core: core, session: session)
            do {
                _ = try await sync.request(server: "https://mock.local", path: path, token: "token", method: method)
                XCTFail("426 must reject the transfer")
            } catch let failure as SyncHTTPFailure { XCTAssertEqual(failure.status, 426) }
            XCTAssertTrue(sync.updateRequired)
        }
    }
    func testReleaseComparison() {
        XCTAssertTrue(AppStoreUpdate.isNewer(current: "0.1.9", latest: "0.1.10"))
        XCTAssertTrue(AppStoreUpdate.isNewer(current: "0.9.9", latest: "1.0"))
        XCTAssertFalse(AppStoreUpdate.isNewer(current: "1.0.0", latest: "0.99.99"))
        XCTAssertFalse(AppStoreUpdate.isNewer(current: "1.0.0", latest: "1.0"))
        XCTAssertFalse(AppStoreUpdate.isNewer(current: "0.1.5", latest: "0.1.6-beta.1"))
    }

    @MainActor func testOnlyNewerMatchingAppStoreListingOffersAnUpdate() async {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [AppStoreLookupServer.self]
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }

        for (bundleID, installed, expected): (String, String, String?) in [
            ("test.memnoter", "0.1.9", "0.1.10"),
            ("test.memnoter", "0.1.10", nil),
            ("test.memnoter", "0.1.11", nil),
            ("test.other-app", "0.1.9", nil),
            ("test.no-listing", "0.1.9", nil),
            ("test.invalid-json", "0.1.9", nil),
            ("test.http-error", "0.1.9", nil),
            ("test.offline", "0.1.9", nil),
        ] {
            let version = await AppStoreUpdate.availableVersion(
                bundleID: bundleID, currentVersion: installed, country: "GB", session: session
            )
            XCTAssertEqual(version, expected, "\(bundleID), installed \(installed)")
        }
    }
}

private final class AppStoreLookupServer: URLProtocol, @unchecked Sendable {
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }

    override func startLoading() {
        guard let url = request.url,
              url.host == "itunes.apple.com", url.path == "/lookup",
              let query = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              query.contains(URLQueryItem(name: "country", value: "GB")),
              let bundleID = query.first(where: { $0.name == "bundleId" })?.value,
              bundleID != "test.offline" else {
            client?.urlProtocol(self, didFailWithError: URLError(.notConnectedToInternet))
            return
        }
        let status = bundleID == "test.http-error" ? 503 : 200
        let body = switch bundleID {
        case "test.no-listing": #"{"results":[]}"#
        case "test.invalid-json": "invalid"
        case "test.http-error": #"{"results":[{"bundleId":"test.http-error","version":"0.1.10"}]}"#
        default: #"{"results":[{"bundleId":"test.unrelated","version":"99.0.0"},{"bundleId":"test.memnoter","version":"0.1.10"}]}"#
        }
        let response = HTTPURLResponse(url: url, statusCode: status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: Data(body.utf8))
        client?.urlProtocolDidFinishLoading(self)
    }

    override func stopLoading() {}
}
