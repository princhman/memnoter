import XCTest
import Security
@testable import Memnoter
final class CoreClientTests: XCTestCase {
    @MainActor func testBackupStopsOnFailedEditorFlushAndIncludesSuccessfulFlush() async throws {
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let client = try await CoreClient.open(directory)
        let before: [Backup] = try await client.call("list_backups", Empty())
        do {
            try await Backup.create(client: client) { throw CocoaError(.fileWriteOutOfSpace) }
            XCTFail("A failed flush must prevent a snapshot")
        } catch let error as CocoaError {
            XCTAssertEqual(error.code, .fileWriteOutOfSpace)
        }
        let failed: [Backup] = try await client.call("list_backups", Empty())
        XCTAssertEqual(before.map(\.id), failed.map(\.id))

        try await Backup.create(client: client) {
            let _: String = try await client.call("create_module", NameArgs(name: "Pending"))
        }
        let backups: [Backup] = try await client.call("list_backups", Empty())
        let snapshot = try XCTUnwrap(backups.first)
        let _: String = try await client.call("create_module", NameArgs(name: "Later"))
        try await client.write("restore_backup", BackupArgs(id: snapshot.id))
        let modules: [NoteModule] = try await client.call("modules", Empty())
        XCTAssertTrue(modules.contains { $0.name == "Pending" })
        XCTAssertFalse(modules.contains { $0.name == "Later" })
    }

    func testBackupTimestampsDistinguishSameDaySnapshots() {
        let first = Backup(id: "first", created_at: 1_700_000_000_000)
        let second = Backup(id: "second", created_at: first.created_at + 1_000)
        XCTAssertNotEqual(first.timestamp, second.timestamp)
    }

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
        let missingCapabilities = request.url?.path == "/v1/capabilities"
        let status = missingCapabilities ? 404 : (verified || authorized ? 200 : 401)
        let body = try! JSONSerialization.data(withJSONObject: missingCapabilities ? ["error": "Not found"] : responses[verified ? "verify" : authorized ? "newKey" : "expired"]!)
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
        try await sync.deleteVerifiedAccount(server: "https://mock.local", token: token)
        XCTAssertNil(sync.account)
        do { try await sync.deleteVerifiedAccount(server: "https://mock.local", token: "expired"); XCTFail("Expired verification must fail") }
        catch { XCTAssertEqual(error.localizedDescription, "Sign in again") }
        do { _ = try await sync.api("https://mock.local", "/v1/key", token: "expired"); XCTFail("401 must reject") }
        catch { XCTAssertEqual(error.localizedDescription, "Sign in again") }
    }

    @MainActor func testPreviouslyFencedVaultPausesWhenServerHasNoCapabilitiesEndpoint() async throws {
        try requireKeychainAccess()
        let directory = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: directory) }
        let core = try await CoreClient.open(directory)
        let config = URLSessionConfiguration.ephemeral; config.protocolClasses = [AuthServer.self]
        let session = URLSession(configuration: config); defer { session.invalidateAndCancel() }
        let keychain = SyncKeychain(service: "sync.ownership.missing.\(UUID().uuidString)")
        defer { try? keychain.delete() }
        let server = "http://127.0.0.1:1"
        try keychain.save(SyncAccount(server: server, email: "a@example.com", userId: "user", token: "test-token", key: Array(repeating: 17, count: 32)))
        let sync = SyncClient(core: core, session: session, keychain: keychain)
        defer { sync.stop() }
        let fence = UUID().uuidString
        _ = try await sync.command("sync_enable_fenced", ["account": #"{"server":"http://127.0.0.1:1","userId":"user"}"#, "fence": fence])
        await sync.start()
        do { try await sync.syncNow(); XCTFail("Sync must pause when the server cannot confirm the local fence") }
        catch { XCTAssertTrue(error.localizedDescription.contains("hasn't confirmed")) }
        XCTAssertEqual(sync.status, "Sync paused.")
        XCTAssertFalse(sync.updateRequired)
        let state = try await sync.command("sync_status") as? [String: Any]
        XCTAssertEqual(state?["ownershipFence"] as? String, fence)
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

    @MainActor func testUpgradedVaultReplaysMovesAndSyncsFencedPDFWrites() async throws {
        try await withUpgradableVault { vault, connected, joining, _ in
            let module = try await connected.core.call("create_module", NameArgs(name: "Ownership"), as: String.self)
            let pdf = try await addPDF(to: connected, module: module)
            connected.nudge()
            try await eventually("The legacy PDF did not reach the server") {
                let state = try await connected.command("sync_status") as? [String: Any]
                return try await vault.fileStatus(pdf) == 200 && state?["pending"] as? Int == 0
            }

            try await vault.upgrade()
            // This client must rediscover the fence after the server closes its v2 socket.
            try await eventually("The connected client did not rediscover the fence") {
                try await connected.core.call("document_ownership_moves_enabled", Empty(), as: Bool.self)
            }
            _ = try await connected.command("place_documents", ["ids": [pdf], "target": ["moduleId": NSNull(), "after": false]])
            let uploadedAfterUpgrade = try await addPDF(to: connected, module: module)
            let update = largeNoteUpdate()
            _ = try await connected.command("add_update", ["moduleId": module, "bytes": update])
            connected.nudge()
            try await eventually("The fenced PDF and large note update did not reach the server") {
                let state = try await connected.command("sync_status") as? [String: Any]
                return try await vault.fileStatus(uploadedAfterUpgrade) == 200 && state?["pending"] as? Int == 0
            }

            try await vault.signIn(joining)
            try await eventually("The new client did not replay the Unassigned PDF") {
                let ready = try await joining.core.call("document_ownership_moves_enabled", Empty(), as: Bool.self)
                guard ready, let documents = try await joining.command("list_documents") as? [[String: Any]] else { return false }
                return documents.contains { $0["id"] as? String == pdf && $0["moduleId"] as? String == "" && $0["available"] as? Bool == true }
            }
            let state = try await joining.command("sync_status") as? [String: Any]
            let downloaded = try await joining.command("sync_snapshot", ["doc": module, "generation": state?["generation"] ?? ""]) as? [UInt8]
            XCTAssertTrue(downloaded == update, "The new client replayed the large note update from its encrypted blob")
            _ = try await joining.command("delete_document", ["id": uploadedAfterUpgrade])
            joining.nudge()
            try await eventually("The fenced PDF deletion did not reach the server") { try await vault.fileStatus(uploadedAfterUpgrade) == 410 }
            XCTAssertFalse(connected.updateRequired || joining.updateRequired)
        }
    }

    @MainActor func testLateLegacyPDFDeleteRemainsLocalAfterUpgradeAndRestart() async throws {
        try await withUpgradableVault { vault, connected, late, lateKeychain in
            let module = try await connected.core.call("create_module", NameArgs(name: "Legacy"), as: String.self)
            let pdf = try await addPDF(to: connected, module: module)
            connected.nudge()
            try await vault.signIn(late)
            try await eventually("The late client did not download the original PDF") {
                (try? await late.command("document_path", ["id": pdf])) is String
            }

            late.pause()
            _ = try await late.command("delete_document", ["id": pdf])
            let before = try await late.command("sync_status") as? [String: Any]
            let queued = try XCTUnwrap(before?["pending"] as? Int)
            XCTAssertGreaterThan(queued, 0)

            try await vault.upgrade()
            late.resume()
            try await eventually("The late client did not quarantine its legacy queue") {
                let state = try await late.command("sync_status") as? [String: Any]
                return state?["ownershipQuarantined"] as? Bool == true && late.status == "Sync paused."
            }
            late.stop()
            let reopened = SyncClient(core: late.core, session: vault.session, keychain: lateKeychain)
            defer { reopened.stop() }
            await reopened.start()
            XCTAssertEqual(reopened.status, "Sync paused.")
            XCTAssertTrue(reopened.error?.contains("Back up now") == true)
            XCTAssertEqual(reopened.pending, queued)
            XCTAssertFalse(reopened.updateRequired)
            do { try await reopened.signOut(); XCTFail("Sign-out must preserve a quarantined queue") }
            catch { XCTAssertNotNil(try lateKeychain.load()) }
            let cloudStatus = try await vault.fileStatus(pdf)
            XCTAssertEqual(cloudStatus, 200, "The late delete never reached the server")
        }
    }

    private struct UpgradableVault {
        let session: URLSession
        let server: String
        let token: String
        let user: String
        let email: String

        @MainActor func signIn(_ sync: SyncClient) async throws {
            try await sync.unlock(server: server, email: email, token: token, user: user, passphrase: "native sync test passphrase")
        }

        @MainActor func upgrade() async throws {
            let fixture = SyncConfiguration.contract
            let path = try XCTUnwrap((fixture["paths"] as? [String: String])?["capabilities"])
            let capability = try XCTUnwrap((fixture["capabilities"] as? [String: String])?["pdfOwnershipMoves"])
            let version = try XCTUnwrap(fixture["ownershipMovesVersion"] as? Int)
            var request = URLRequest(url: try XCTUnwrap(URL(string: server + path)))
            request.httpMethod = "POST"
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            request.setValue(String(version), forHTTPHeaderField: "X-Memnoter-Protocol-Version")
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(["capability": capability])
            let (data, response) = try await session.data(for: request)
            XCTAssertEqual((response as? HTTPURLResponse)?.statusCode, 200, String(decoding: data, as: UTF8.self))
            let state = try JSONSerialization.jsonObject(with: data) as? [String: Any]
            XCTAssertNotNil(state?["fence"] as? [String: Any])
        }

        func fileStatus(_ id: String) async throws -> Int {
            var request = URLRequest(url: try XCTUnwrap(URL(string: server + "/v1/files/" + id)))
            request.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            let (_, response) = try await session.data(for: request)
            return try XCTUnwrap(response as? HTTPURLResponse).statusCode
        }
    }

    @MainActor private func withUpgradableVault(_ test: (UpgradableVault, SyncClient, SyncClient, SyncKeychain) async throws -> Void) async throws {
        let config = URLSessionConfiguration.ephemeral
        config.timeoutIntervalForRequest = 3
        let session = URLSession(configuration: config)
        defer { session.invalidateAndCancel() }
        let server = "http://localhost:8787"
        do { _ = try await session.data(from: URL(string: server)!) }
        catch { throw XCTSkip("Start the local sync Worker on port 8787 for native E2E") }
        try requireKeychainAccess()
        let root = FileManager.default.temporaryDirectory.appendingPathComponent(UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let a = try await CoreClient.open(root.appendingPathComponent("a"))
        let b = try await CoreClient.open(root.appendingPathComponent("b"))
        let ka = SyncKeychain(service: "sync.ownership.a.\(UUID().uuidString)")
        let kb = SyncKeychain(service: "sync.ownership.b.\(UUID().uuidString)")
        defer { try? ka.delete(); try? kb.delete() }
        let first = SyncClient(core: a, session: session, keychain: ka)
        let second = SyncClient(core: b, session: session, keychain: kb)
        defer { first.stop(); second.stop() }
        let email = "native-ownership-\(UUID().uuidString)@example.com"
        let start = try await first.api(server, "/v1/auth/start", method: "POST", body: ["email": email])
        let code = try XCTUnwrap(start["devCode"] as? String)
        let (token, user, _) = try await first.signIn(server: server, email: email, code: code)
        let capabilities = try await first.api(server, "/v1/capabilities", token: token)
        try XCTSkipUnless(capabilities["canEnable"] as? Bool == true, "Set PDF_OWNERSHIP_UPGRADES=1 on the local Worker")
        let vault = UpgradableVault(session: session, server: server, token: token, user: user, email: email)
        try await vault.signIn(first)
        try await test(vault, first, second, kb)
    }

    @MainActor private func addPDF(to client: SyncClient, module: String) async throws -> String {
        let record = try await client.command("add_document_bytes", [
            "moduleId": module, "name": "Sync test.pdf", "bytes": Array("%PDF-1.7\n%%EOF".utf8)
        ]) as? [String: Any]
        return try XCTUnwrap(record?["id"] as? String)
    }

    private func largeNoteUpdate() -> [UInt8] {
        // Yjs v1 update containing one paragraph and one text block. The text
        // length exceeds the server's inline limit, so the note uses R2.
        let length = (syncProtocolFixture()["MAX_BLOB_BYTES"] as! Int) + 128
        var update: [UInt8] = [2,2,3,0,7,1,7,100,101,102,97,117,108,116,3,9,112,97,114,97,103,114,97,112,104,7,0,3,0,6,1,1,0,4,0,3,1]
        var remaining = length
        while remaining >= 128 {
            update.append(UInt8(remaining & 127) | 128)
            remaining >>= 7
        }
        update.append(UInt8(remaining))
        update.append(contentsOf: repeatElement(UInt8(ascii: "a"), count: length))
        update.append(0)
        return update
    }

    @MainActor private func eventually(_ failure: String = "Native clients did not converge", _ predicate: () async throws -> Bool) async throws {
        for _ in 0..<100 {
            if try await predicate() { return }
            try await Task.sleep(for: .milliseconds(200))
        }
        throw SyncFailure(message: "\(failure) within 20 seconds")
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

final class FileFolderLayoutTests: XCTestCase {
    func testFolderEdgeAcceptsDifferentParentsButRejectsDescendants() throws {
        let root = FileFolderRecord.folder(name: "Course", parent: nil, module: "m")
        let child = FileFolderRecord.folder(name: "Notes", parent: root.id, module: "m")
        let other = FileFolderRecord.folder(name: "Worksheets", parent: nil, module: "m")
        let layout = FileFolderLayout(items: [root, child, other], documentIds: [])
        let rules = FileDropRules(layout: layout, documents: [], canChangeOwner: false)
        let edge = FileDropTarget.besideFolder(child.id, scope: "m", after: false)
        XCTAssertTrue(rules.accepts(.folder(try XCTUnwrap(layout.folder(other.id)), scope: "m"), at: edge))
        XCTAssertFalse(rules.accepts(.folder(try XCTUnwrap(layout.folder(root.id)), scope: "m"), at: edge))
    }

    func testMixedOwnershipAllowsSiblingReorderingButGuardsCrossParentEdges() throws {
        let root = FileFolderRecord.folder(name: "Course", parent: nil, module: "m")
        let child = FileFolderRecord.folder(name: "Notes", parent: root.id, module: "m")
        let other = FileFolderRecord.folder(name: "Worksheets", parent: nil, module: "m")
        let nested = FileFolderRecord.folder(name: "Answers", parent: other.id, module: "m")
        let layout = FileFolderLayout(items: [root, child, other, nested, .placement("doc", in: nested.id, sortOrder: 0)],
                                      documentIds: ["doc"])
        let doc = LibraryDocument(id: "doc", moduleId: "other", moduleName: "", name: "A.pdf",
                                  kind: "pdf", size: 1, pageCount: nil, createdAt: 0, available: true)
        let source = FileMoveSource.folder(try XCTUnwrap(layout.folder(other.id)), scope: "m")
        let edge = FileDropTarget.besideFolder(child.id, scope: "m", after: false)
        let rules = FileDropRules(layout: layout, documents: [doc], canChangeOwner: false)
        XCTAssertTrue(rules.accepts(source, at: .besideFolder(root.id, scope: "m", after: true)))
        XCTAssertFalse(rules.accepts(source, at: edge))
        XCTAssertTrue(FileDropRules(layout: layout, documents: [doc], canChangeOwner: true).accepts(source, at: edge))
    }

    func testDeletedFolderReleasesFilesAndSubfoldersToLiveParent() {
        let root = FileFolderRecord.folder(name: "Course", parent: nil, module: "m")
        var old = FileFolderRecord.folder(name: "Old", parent: root.id, module: "m")
        old.deleted = true
        let child = FileFolderRecord.folder(name: "Notes", parent: old.id, module: "m")
        let layout = FileFolderLayout(items: [child, old, root, .placement("doc", in: old.id, sortOrder: 0)], documentIds: ["doc"])
        XCTAssertEqual(layout.locations["doc"], root.id)
        XCTAssertEqual(layout.path(of: child.id), ["Course", "Notes"])
        XCTAssertNil(layout.folder(old.id))
    }

    func testConflictingMovesBreakCycleAtLowestIdRegardlessOfOrder() {
        var a = FileFolderRecord.folder(name: "A", parent: nil, module: "m")
        let b = FileFolderRecord.folder(name: "B", parent: a.id, module: "m")
        a.parent_id = b.id
        for items in [[a, b], [b, a]] {
            let layout = FileFolderLayout(items: items, documentIds: [])
            XCTAssertEqual(layout.children(of: nil).map(\.id), [min(a.id, b.id)])
            XCTAssertEqual(layout.path(of: max(a.id, b.id)).count, 2)
        }
    }
}
