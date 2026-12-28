import Foundation
import Security
import MemnoterCore

@MainActor enum SyncConfiguration {
    static let contract = (try! JSONSerialization.jsonObject(with: Data(syncContract().utf8))) as! [String: Any]
    static func integer(_ key: String) -> Int { contract[key] as! Int }
    static func text(_ key: String) -> String { contract[key] as! String }
    static func path(_ key: String) -> String { (contract["paths"] as! [String: String])[key]! }
    static let closeOwnershipFenceChanged = 4004
    static func server(_ value: String) -> String {
        var value = value
        while value.hasSuffix("/") { value.removeLast() }
        return value
    }
    static var defaultServer: String { Bundle.main.object(forInfoDictionaryKey: "SyncServerURL") as? String ?? text("defaultServer") }
}

struct SyncAccount: Codable, Sendable {
    let server: String
    let email: String
    let userId: String
    let token: String
    let key: [UInt8]
}
struct SyncFailure: LocalizedError {
    let message: String
    var errorDescription: String? { message }
}
struct SyncHTTPFailure: LocalizedError {
    let status: Int
    let message: String
    var errorDescription: String? { message }
}
private struct SyncOwnershipFence: Decodable {
    let id: String
    let head: Int64
}
private struct SyncVaultCapabilities: Decodable {
    let pending: Bool
    let fence: SyncOwnershipFence?
}
private struct SyncPaused: LocalizedError {
    let message: String
    var errorDescription: String? { message }

    static let pendingUpgrade = Self(message: "Finish the PDF move upgrade on your Mac, then tap Sync now.")
    static let unconfirmedFence = Self(message: "The server hasn't confirmed this device's PDF move upgrade. Check the upgrade on your Mac, then try again.")
    static let quarantined = Self(message: "Pre-upgrade Files changes are still on this device. Use Back up now in Settings to preserve them, then contact Support for help recovering them.")
}
private struct RejectedObjectWrite {
    let fenceID: String?
    let failure: SyncHTTPFailure
}
struct SyncKeychain {
    var service = "com.memnoter.sync"
    private var query: [String: Any] { [kSecClass as String: kSecClassGenericPassword, kSecAttrService as String: service, kSecAttrAccount as String: "account"] }
    func load() throws -> SyncAccount? {
        var q = query
        q[kSecReturnData as String] = true
        var item: CFTypeRef?
        let status = SecItemCopyMatching(q as CFDictionary, &item)
        if status == errSecItemNotFound { return nil }
        guard status == errSecSuccess, let data = item as? Data else { throw SyncFailure(message: "Keychain read failed (\(status))") }
        return try JSONDecoder().decode(SyncAccount.self, from: data)
    }
    func save(_ account: SyncAccount) throws {
        let attributes: [String: Any] = [kSecValueData as String: try JSONEncoder().encode(account), kSecAttrAccessible as String: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly]
        var status = SecItemUpdate(query as CFDictionary, attributes as CFDictionary)
        if status == errSecItemNotFound { status = SecItemAdd(query.merging(attributes) { _, new in new } as CFDictionary, nil) }
        guard status == errSecSuccess else { throw SyncFailure(message: "Keychain write failed (\(status))") }
    }
    func delete() throws {
        let status = SecItemDelete(query as CFDictionary)
        guard status == errSecSuccess || status == errSecItemNotFound else { throw SyncFailure(message: "Keychain delete failed (\(status))") }
    }
}

/// Wakes during a pass coalesce into one
/// follow-up pass; only lifecycle cancellation interrupts active work.
@MainActor final class SyncTransferWorker {
    private let pass: @MainActor () async throws -> Void
    private let onError: @MainActor (Error) -> Void
    private var worker: Task<Void, Never>?
    var isRunning: Bool { worker != nil }
    private var again = false
    private var generation = UUID()

    init(pass: @escaping @MainActor () async throws -> Void,
         onError: @escaping @MainActor (Error) -> Void) {
        self.pass = pass; self.onError = onError
    }
    func nudge() {
        if worker != nil { again = true; return }
        let owner = generation
        worker = Task {
            repeat {
                again = false
                do { try await pass() }
                catch { if !Task.isCancelled, owner == generation { onError(error) } }
            } while again && !Task.isCancelled && owner == generation
            if owner == generation { worker = nil }
        }
    }
    func cancel() {
        generation = UUID()
        worker?.cancel(); worker = nil; again = false
    }
}

/// URLSession owns transport; Rust owns transactions and wire-compatible crypto.
/// One connection task serializes receive/apply/ack. Reconnect always reads the durable cursor.
@MainActor @Observable final class SyncClient {
    let core: CoreClient
    private let session: URLSession
    private let keychain: SyncKeychain
    var account: SyncAccount?
    var status = "Not running."
    var error: String?
    var updateRequired = false
    var pending = 0
    var lastSynced: Date?
    private(set) var isSyncingNow = false
    private(set) var ownershipQuarantined = false
    var accessibilityStatus: String {
        [status, "\(pending) pending changes", lastSynced.map { "Last synced \($0.formatted(date: .abbreviated, time: .shortened))" }]
            .compactMap { $0 }.joined(separator: ". ")
    }
    var onFile: ((String, String) async throws -> Void)?
    private var connection: Task<Void, Never>?
    private var ticker: Task<Void, Never>?
    private var fileRetryTask: Task<Void, Never>?
    private var pushWaiters: [UUID: CheckedContinuation<Bool, Never>] = [:]
    @ObservationIgnored private var transfers: SyncTransferWorker!
    @ObservationIgnored private var fileTransfers: SyncFileTransfers!
    private var socket: URLSessionWebSocketTask?
    private var ready = false
    private var engine: SyncSession?
    private var databaseGeneration = ""
    private var ownershipFence: SyncOwnershipFence?
    private var rejectedObjectWrite: RejectedObjectWrite?
    private var generation = UUID()
    private var suspended = false
    private var fatal = false
    private var changingAccount = false
    init(core: CoreClient, session: URLSession = .shared, keychain: SyncKeychain = SyncKeychain()) {
        self.core = core; self.session = session; self.keychain = keychain
        transfers = SyncTransferWorker(pass: { [weak self] in
            guard let self else { return }
            try await push()
            try Task.checkCancellation()
            guard ready, let account else { return }
            do {
                try await fileTransfers.run(account: account, owner: generation)
                try Task.checkCancellation()
                scheduleFileRetry()
            }
            catch let failure as SyncHTTPFailure where failure.status == 401 {
                try Task.checkCancellation()
                requireSignIn()
                throw failure
            }
        }, onError: { [weak self] failure in
            guard let self, rejectedObjectWrite == nil else { return }
            error = failure.localizedDescription
        })
        fileTransfers = SyncFileTransfers(command: { [unowned self] in
            try await command($0, $1)
        }, readFile: { [core] in try await core.readSyncFile($0) }, storeFile: { [core] in
            try await core.storeSyncFile($0, moduleId: $1, fileType: $2, bytes: $3, generation: $4)
        }, object: { [unowned self] id, account, data in
            try await object("files", id, account: account, method: data == nil ? "GET" : "PUT", body: data)
        }, deleteObject: { [unowned self] id, account in
            _ = try await object("files", id, account: account, method: "DELETE")
        }, isCurrent: { [unowned self] in $0 == generation }, onFile: { [unowned self] in
            try await onFile?($0, $1)
        }, onError: { [weak self] in self?.error = $0.localizedDescription })
    }
    func command(_ name: String, _ args: [String: Any] = [:]) async throws -> Any {
        let json = String(decoding: try JSONSerialization.data(withJSONObject: args), as: UTF8.self)
        return try JSONSerialization.jsonObject(with: Data(try await core.raw(name, json: json).utf8), options: .fragmentsAllowed)
    }
    func request(server: String, path: String, token: String? = nil, method: String = "GET", body: Data? = nil, binary: Bool = false) async throws -> Data {
        try Task.checkCancellation()
        guard let url = URL(string: SyncConfiguration.server(server) + path), ["https", "http"].contains(url.scheme) else { throw SyncFailure(message: "Invalid sync server") }
        var req = URLRequest(url: url); req.httpMethod = method; req.httpBody = body; req.timeoutInterval = 20
        let isObject = path.hasPrefix(SyncConfiguration.path("files")) || path.hasPrefix(SyncConfiguration.path("blobs"))
        let writeSocket = isObject && method != "GET" ? socket : nil
        let fenceID = writeSocket == nil ? nil : ownershipFence?.id
        let owner = generation
        if let token {
            req.setValue("Bearer \(token)", forHTTPHeaderField: "Authorization")
            req.setValue(String(SyncConfiguration.integer(fenceID == nil ? "version" : "ownershipMovesVersion")), forHTTPHeaderField: "X-Memnoter-Protocol-Version")
        }
        if let fenceID { req.setValue(fenceID, forHTTPHeaderField: "X-Memnoter-Ownership-Fence") }
        if body != nil { req.setValue(binary ? "application/octet-stream" : "application/json", forHTTPHeaderField: "Content-Type") }
        let (data, response) = try await session.data(for: req)
        try Task.checkCancellation()
        guard owner == generation, writeSocket == nil || writeSocket === socket else { throw CancellationError() }
        guard let response = response as? HTTPURLResponse, (200..<300).contains(response.statusCode) else {
            var message: String?
            do { message = (try JSONSerialization.jsonObject(with: data) as? [String: Any])?["error"] as? String }
            catch { NSLog("Sync HTTP error response was not JSON: %@", error.localizedDescription) }
            let failure = SyncHTTPFailure(status: (response as? HTTPURLResponse)?.statusCode ?? 0, message: message ?? "Sync server refused the request. Sign in again if your session expired.")
            if failure.status == 426 {
                if let writeSocket {
                    // The vault can be fenced between replay and an object write.
                    // Discover its new state before offering an app update.
                    rejectedObjectWrite = RejectedObjectWrite(fenceID: fenceID, failure: failure)
                    ready = false
                    writeSocket.cancel(with: .goingAway, reason: nil)
                } else {
                    requireUpdate(failure.localizedDescription)
                }
            }
            throw failure
        }
        return data
    }
    func api(_ server: String, _ path: String, token: String? = nil, method: String = "GET", body: [String: Any]? = nil) async throws -> [String: Any] {
        let data = try await request(server: server, path: path, token: token, method: method, body: try body.map { try JSONSerialization.data(withJSONObject: $0) })
        guard let result = try JSONSerialization.jsonObject(with: data) as? [String: Any] else { throw SyncFailure(message: "Invalid sync server response") }
        return result
    }
    private func identity(_ account: SyncAccount) throws -> String {
        String(decoding: try JSONSerialization.data(withJSONObject: ["server": SyncConfiguration.server(account.server), "userId": account.userId], options: [.sortedKeys, .withoutEscapingSlashes]), as: UTF8.self)
    }
    private func vaultCapabilities(_ account: SyncAccount) async throws -> SyncVaultCapabilities? {
        do {
            let data = try await request(server: account.server, path: SyncConfiguration.path("capabilities"), token: account.token)
            let capabilities = try JSONDecoder().decode(SyncVaultCapabilities.self, from: data)
            if let fence = capabilities.fence, UUID(uuidString: fence.id) == nil || fence.head < 0 {
                throw SyncPaused.unconfirmedFence
            }
            return capabilities
        } catch let failure as SyncHTTPFailure where failure.status == 404 {
            // Servers that predate vault capabilities still support protocol 2.
            return nil
        }
    }
    private func localStatus() async throws -> [String: Any] {
        guard let state = try await command("sync_status") as? [String: Any], state["generation"] is String else {
            throw SyncFailure(message: "Invalid local sync state")
        }
        return state
    }
    private func enableLocalAccount(_ account: SyncAccount, state: [String: Any], fence: SyncOwnershipFence?) async throws -> [String: Any] {
        let identity = try identity(account)
        let stored = state["account"] as? String
        if stored == identity { return state }
        guard stored == nil || stored == account.userId else {
            throw SyncPaused(message: "Sign in with the account linked to this device to keep its pending changes.")
        }
        if let fence, stored == nil {
            do {
                _ = try await command("sync_enable_fenced", ["account": identity, "fence": fence.id])
            } catch {
                throw SyncPaused(message: error.localizedDescription)
            }
        } else {
            _ = try await command("sync_enable", ["account": identity])
        }
        return try await localStatus()
    }
    private func requireUpdate(_ message: String) {
        updateRequired = true; fatal = true; stop(); status = "Sync stopped."; error = message
    }
    private func showPaused(_ pause: SyncPaused) {
        fatal = true; stop(); status = "Sync paused."; error = pause.localizedDescription
    }
    private func requireSignIn() {
        // Refresh credentials without clearing an outbox that may precede a fence.
        account = nil
        showPaused(SyncPaused(message: "Sign in again to sync the changes kept on this device."))
    }
    private func checkCurrent(_ owner: UUID) throws {
        guard owner == generation, !Task.isCancelled else { throw CancellationError() }
    }
    func start() async {
        stop()
        let owner = generation
        do {
            #if DEBUG
            if ProcessInfo.processInfo.arguments.contains("--simulate-sync-update-required") {
                engine = try SyncSession(key: Data(repeating: 0, count: 32), cursor: 0)
                try await execute(drive("frame", "{\"t\":\"error\",\"fatal\":true,\"message\":\"Please update Memnoter to keep syncing\"}"), owner: generation)
                return
            }
            #endif
            account = try keychain.load()
            let state = try await localStatus()
            try checkCurrent(owner)
            pending = state["pending"] as? Int ?? 0
            ownershipQuarantined = state["ownershipQuarantined"] as? Bool == true
            if ownershipQuarantined {
                showPaused(.quarantined)
            } else if account != nil {
                fatal = false
                resume()
            } else if state["account"] is String {
                requireSignIn()
            }
        } catch is CancellationError { return }
        catch { self.error = error.localizedDescription }
    }
    func signIn(server: String, email: String, code: String) async throws -> (String, String, Bool) {
        let auth = try await api(server, SyncConfiguration.path("authVerify"), method: "POST", body: ["email": email, "code": code])
        guard let token = auth["token"] as? String, let user = auth["userId"] as? String else { throw SyncFailure(message: "Invalid sign-in response") }
        let info = try await api(server, SyncConfiguration.path("key"), token: token)
        return (token, user, info["key"] is NSNull)
    }
    func unlock(server: String, email: String, token: String, user: String, passphrase: String) async throws {
        var info = try await api(server, SyncConfiguration.path("key"), token: token)["key"] as? [String: String]
        var freshKey: (salt: String, key: [UInt8])?
        if info == nil {
            let salt = Array(syncNewSalt())
            let key = await Task.detached { nativeDeriveKey(passphrase: passphrase, salt: salt) }.value
            let check = try syncKeyCheck(key: Data(key), check: nil)
            freshKey = (Data(salt).base64EncodedString(), key)
            info = try await api(server, SyncConfiguration.path("key"), token: token, method: "PUT", body: ["salt": Data(salt).base64EncodedString(), "check": Data(check).base64EncodedString()])["key"] as? [String: String]
        }
        guard let info, let salt = Data(base64Encoded: info["salt"] ?? ""), let check = Data(base64Encoded: info["check"] ?? "") else { throw SyncFailure(message: "Invalid encryption parameters") }
        let key: [UInt8]
        if let freshKey, freshKey.salt == info["salt"] { key = freshKey.key }
        else { key = await Task.detached { nativeDeriveKey(passphrase: passphrase, salt: Array(salt)) }.value }
        _ = try syncKeyCheck(key: Data(key), check: check)
        let account = SyncAccount(server: SyncConfiguration.server(server), email: email, userId: user, token: token, key: key)
        let capabilities = try await vaultCapabilities(account)
        if capabilities?.pending == true {
            throw SyncPaused(message: "Finish the PDF move upgrade on your Mac, then try turning on sync again.")
        }
        changingAccount = true
        stop()
        defer { changingAccount = false; if !suspended { resume() } }
        try await requireRecoveryClear()
        let state = try await localStatus()
        if let previous = state["ownershipFence"] as? String, previous != capabilities?.fence?.id {
            throw SyncPaused.unconfirmedFence
        }
        _ = try await enableLocalAccount(account, state: state, fence: capabilities?.fence)
        try keychain.save(account)
        self.account = account; fatal = false; updateRequired = false
    }
    func requireRecoveryClear() async throws {
        let state = try await localStatus()
        ownershipQuarantined = state["ownershipQuarantined"] as? Bool == true
        if ownershipQuarantined {
            showPaused(.quarantined)
            throw SyncPaused.quarantined
        }
    }
    func signOut() async throws {
        let wasChangingAccount = changingAccount
        changingAccount = true
        defer { changingAccount = wasChangingAccount }
        stop()
        try await requireRecoveryClear()
        _ = try await command("sync_disable")
        try keychain.delete(); account = nil
        pending = 0; lastSynced = nil; status = "Not running."; error = nil
    }
    // The email was verified but the encrypted vault has not been unlocked.
    // Never disable a different local account or discard pending recovery state.
    func deleteVerifiedAccount(server: String, token: String) async throws {
        let state = try await localStatus()
        guard account == nil, !token.isEmpty, state["account"] as? String == nil,
              state["ownershipQuarantined"] as? Bool != true else {
            throw SyncFailure(message: "Resolve pending sync changes before deleting the account.")
        }
        _ = try await request(server: server, path: SyncConfiguration.path("account"), token: token, method: "DELETE")
    }
    func deleteAccount() async throws {
        guard let account else { throw SyncFailure(message: "Sign in again") }
        // Preserve the credentials for a retry if the server cannot finish.
        changingAccount = true
        stop()
        defer {
            changingAccount = false
            if !suspended { resume() }
        }
        try await requireRecoveryClear()
        _ = try await request(server: account.server, path: SyncConfiguration.path("account"), token: account.token, method: "DELETE")
        try await signOut()
        error = nil
    }
    func stop() {
        generation = UUID(); connection?.cancel(); ticker?.cancel()
        connection = nil; ticker = nil; engine = nil; rejectedObjectWrite = nil
        disconnect()
        finishPushWaiters(false)
    }
    private func disconnect() {
        ready = false; ownershipFence = nil
        fileRetryTask?.cancel(); fileRetryTask = nil; transfers.cancel(); fileTransfers.reset()
        socket?.cancel(with: .goingAway, reason: nil); socket = nil
    }
    func pause() { suspended = true; stop() }
    func resume() {
        suspended = false
        guard !fatal, !changingAccount else { return }
        guard account != nil, connection == nil else { nudge(); return }
        let owner = generation
        connection = Task { [weak self] in
            guard let self else { return }
            while !Task.isCancelled && owner == generation {
                do { try await connect(owner) }
                catch {
                    guard !Task.isCancelled, owner == generation else { return }
                    let closeCode = socket?.closeCode.rawValue
                    disconnect()
                    if closeCode == SyncConfiguration.integer("closeSignedOut") {
                        do { try await signOut(); self.error = "Signed out because the cloud data was deleted." }
                        catch { self.error = "Cloud data was deleted, but local sign-out failed: \(error.localizedDescription)" }
                        return
                    }
                    if let pause = error as? SyncPaused { showPaused(pause); return }
                    let fenceChanged = closeCode == SyncConfiguration.closeOwnershipFenceChanged || rejectedObjectWrite != nil
                    if (error as? SyncHTTPFailure)?.status == 401 { requireSignIn(); return }
                    if !fatal, !fenceChanged {
                        do {
                            guard let current = account else { return }
                            _ = try await api(current.server, SyncConfiguration.path("key"), token: current.token)
                        }
                        catch let auth as SyncHTTPFailure where auth.status == 401 {
                            guard !Task.isCancelled, owner == generation else { return }
                            requireSignIn(); return
                        }
                        catch { NSLog("Sync authentication probe failed: %@", error.localizedDescription) }
                    }
                    guard !Task.isCancelled, owner == generation else { return }
                    if fatal || closeCode == SyncConfiguration.integer("closePolicy") {
                        stop(); self.error = error.localizedDescription; status = "Sync stopped."; return
                    }
                    self.error = fenceChanged ? nil : error.localizedDescription
                    status = fenceChanged ? "Checking the PDF move upgrade…" : "Offline. Changes are kept on this device and sync when you're back online."
                    do {
                        let actions = try engine.map { _ in try drive("closed", ["code": closeCode ?? 1006, "reason": error.localizedDescription]) }
                        let delay = actions?.first?["delay_ms"] as? Int ?? 1_000
                        try await Task.sleep(for: .milliseconds(delay))
                    } catch is CancellationError { return }
                    catch { self.error = error.localizedDescription; stop(); return }
                }
            }
        }
        ticker = Task { [weak self] in
            while !Task.isCancelled {
                do { try await Task.sleep(for: .milliseconds(SyncConfiguration.integer("PING_EVERY_MS"))) } catch { return }
                guard !Task.isCancelled, let self else { return }
                if rejectedObjectWrite == nil, let current = socket {
                    do { try await execute(drive("tick", [:]), owner: generation) }
                    catch {
                        guard !Task.isCancelled, current === socket else { continue }
                        self.error = error.localizedDescription; current.cancel(with: .goingAway, reason: nil)
                    }
                }
            }
        }
    }
    /// Reconnect to pull from the durable cursor, then wait for upload acknowledgments.
    func syncNow() async throws {
        guard account != nil, !isSyncingNow else { return }
        if ownershipQuarantined { throw SyncPaused.quarantined }
        isSyncingNow = true
        defer { isSyncingNow = false }
        stop(); fatal = false; error = nil; resume()
        let owner = generation
        let deadline = ContinuousClock.now + .seconds(30)
        do {
            while ContinuousClock.now < deadline {
                try Task.checkCancellation()
                guard owner == generation, !suspended, account != nil else {
                    throw SyncFailure(message: error ?? "Sync was interrupted. Try again when the app is active.")
                }
                if ready {
                    try await checkPushWaiters()
                    guard owner == generation, !Task.isCancelled else { throw CancellationError() }
                    if pending == 0, !transfers.isRunning {
                        if let error { throw SyncFailure(message: error) }
                        lastSynced = Date(); status = "Up to date"
                        return
                    }
                    if pending > 0 { nudge() }
                }
                try await Task.sleep(for: .milliseconds(100))
            }
            throw SyncFailure(message: error ?? "Sync timed out. Check your connection and try again.")
        } catch {
            self.error = error.localizedDescription
            throw error
        }
    }
    func nudge() {
        guard !suspended, ready else { return }
        transfers.nudge()
    }

    private func scheduleFileRetry() {
        fileRetryTask?.cancel()
        guard let delay = fileTransfers.nextDelay else { return }
        fileRetryTask = Task { [weak self] in
            do { try await Task.sleep(for: .milliseconds(Int64(delay))) } catch { return }
            self?.nudge()
        }
    }
    private func finishPushWaiters(_ acknowledged: Bool) {
        let waiters = pushWaiters.values
        pushWaiters.removeAll()
        for waiter in waiters { waiter.resume(returning: acknowledged) }
    }
    private func checkPushWaiters() async throws {
        let state = try await localStatus()
        try Task.checkCancellation()
        pending = state["pending"] as? Int ?? 0
        if pending == 0 { finishPushWaiters(true) }
    }
    func pushAndWait() async throws -> Bool {
        guard account != nil else { return true }
        try await checkPushWaiters()
        if pending == 0 { return true }
        guard !fatal, !ownershipQuarantined else { return false }
        let id = UUID()
        return await withCheckedContinuation { continuation in
            pushWaiters[id] = continuation
            nudge()
            Task {
                do { try await Task.sleep(for: .seconds(3)) } catch { return }
                pushWaiters.removeValue(forKey: id)?.resume(returning: false)
            }
        }
    }

    private func drive(_ event: String, _ payload: Any) throws -> [[String: Any]] {
        guard let engine else { throw SyncFailure(message: "Sync session is unavailable") }
        let data = try JSONSerialization.data(withJSONObject: payload, options: .fragmentsAllowed)
        let result = try engine.drive(event: event, payload: String(decoding: data, as: UTF8.self))
        guard let actions = try JSONSerialization.jsonObject(with: Data(result.utf8)) as? [[String: Any]] else { throw SyncFailure(message: "Invalid core sync actions") }
        return actions
    }
    private func execute(_ actions: [[String: Any]], owner: UUID, frame: String? = nil) async throws {
        for action in actions {
            guard owner == generation, !Task.isCancelled else { throw CancellationError() }
            switch action["action"] as? String {
            case "send":
                guard rejectedObjectWrite == nil, let socket, let text = action["text"] as? String else { throw URLError(.networkConnectionLost) }
                try await socket.send(.string(text))
            case "apply":
                let result = try await command("sync_apply", ["entries": action["entries"] ?? [], "cursor": action["cursor"] ?? 0, "generation": databaseGeneration])
                try checkCurrent(owner)
                try await deliver(result)
                lastSynced = Date()
            case "ack":
                _ = try await command("sync_ack", ["maxId": action["max_id"] ?? 0, "generation": databaseGeneration])
                try await checkPushWaiters()
                if pending > 0 { nudge() }
                lastSynced = Date()
            case "cursor": _ = try await command("sync_set_cursor", ["cursor": action["cursor"] ?? 0, "generation": databaseGeneration])
            case "upload":
                guard let account, let id = action["id"] as? String, let bytes = action["bytes"] as? [UInt8] else { throw SyncFailure(message: "Invalid upload") }
                _ = try await object("blobs", id, account: account, method: "PUT", body: Data(bytes))
            case "download":
                guard let account, let id = action["id"] as? String, let frame else { throw SyncFailure(message: "Invalid download") }
                let bytes = try await object("blobs", id, account: account)
                guard owner == generation, !Task.isCancelled else { throw CancellationError() }
                _ = try drive("blob", ["id": id, "bytes": Array(bytes)])
                try await execute(drive("frame", frame), owner: owner, frame: frame)
            case "snapshot":
                guard ready, let doc = action["doc"] as? String else { continue }
                let bytes = try await command("sync_snapshot", ["doc": doc, "generation": databaseGeneration])
                try checkCurrent(owner)
                try await execute(drive("compact", ["doc": doc, "cursor": action["cursor"] ?? 0, "bytes": bytes]), owner: owner)
            case "ready":
                guard rejectedObjectWrite == nil else { throw URLError(.networkConnectionLost) }
                if !ready, let fence = ownershipFence {
                    // The engine has already applied replay and persisted the ready cursor.
                    _ = try await command("sync_ownership_ready", ["fence": fence.id, "head": fence.head, "generation": databaseGeneration])
                    try checkCurrent(owner)
                }
                ready = true; error = nil; lastSynced = Date(); status = "Up to date"; nudge()
            case "close":
                if action["reason"] as? String == "Please update Memnoter to keep syncing" { updateRequired = true }
                if action["code"] as? Int == SyncConfiguration.integer("closePolicy") { fatal = true }
                socket?.cancel(with: .init(rawValue: action["code"] as? Int ?? 4000) ?? .goingAway, reason: nil)
                throw SyncFailure(message: action["reason"] as? String ?? "Sync stopped")
            case "signedOut": try await signOut()
            default: break
            }
        }
    }
    private func connect(_ owner: UUID) async throws {
        guard let account, var url = URLComponents(string: SyncConfiguration.server(account.server) + SyncConfiguration.path("sync")),
              let scheme = url.scheme, ["https", "http"].contains(scheme) else { throw SyncFailure(message: "Invalid sync connection URL") }
        status = "Syncing…"; error = nil
        let local = try await localStatus()
        try checkCurrent(owner)
        pending = local["pending"] as? Int ?? 0
        ownershipQuarantined = local["ownershipQuarantined"] as? Bool == true
        if ownershipQuarantined { throw SyncPaused.quarantined }

        let capabilities = try await vaultCapabilities(account)
        try checkCurrent(owner)
        if capabilities?.pending == true { throw SyncPaused.pendingUpgrade }
        let fence = capabilities?.fence
        if let previous = local["ownershipFence"] as? String, previous != fence?.id {
            throw SyncPaused.unconfirmedFence
        }
        if let rejectedObjectWrite, rejectedObjectWrite.fenceID == fence?.id {
            requireUpdate(rejectedObjectWrite.failure.localizedDescription)
            throw CancellationError()
        }
        rejectedObjectWrite = nil

        let state = try await enableLocalAccount(account, state: local, fence: fence)
        try checkCurrent(owner)
        databaseGeneration = state["generation"] as? String ?? ""
        if let fence {
            do {
                _ = try await command("sync_prepare_ownership", ["fence": fence.id, "generation": databaseGeneration])
            } catch {
                try checkCurrent(owner)
                let updated = try await localStatus()
                try checkCurrent(owner)
                ownershipQuarantined = updated["ownershipQuarantined"] as? Bool == true
                if ownershipQuarantined { throw SyncPaused.quarantined }
                throw SyncPaused(message: error.localizedDescription)
            }
        }
        try checkCurrent(owner)
        let result = try await command("sync_reconcile", ["generation": databaseGeneration])
        try checkCurrent(owner)
        try await deliver(result)
        try checkCurrent(owner)

        url.scheme = url.scheme == "https" ? "wss" : "ws"
        guard let endpoint = url.url else { throw SyncFailure(message: "Invalid sync connection URL") }
        let ws = session.webSocketTask(with: endpoint, protocols: [SyncConfiguration.text("protocol"), SyncConfiguration.text("authPrefix") + account.token])
        ownershipFence = fence
        if fence != nil { status = "Catching up after the PDF move upgrade…" }
        ws.maximumMessageSize = SyncConfiguration.integer("MAX_FRAME_BYTES"); socket = ws; ws.resume()
        let cursor = state["cursor"] as? Int64 ?? 0
        if engine == nil { engine = try SyncSession(key: Data(account.key), cursor: cursor) }
        // Let the engine reset replay state. Swift supplies the transport's negotiated envelope.
        let actions = try drive("hello", ["cursor": cursor])
        guard let text = actions.first?["text"] as? String,
              var hello = try JSONSerialization.jsonObject(with: Data(text.utf8)) as? [String: Any] else {
            throw SyncFailure(message: "Invalid core sync hello")
        }
        hello["ownershipAware"] = true
        if let fence {
            hello["v"] = SyncConfiguration.integer("ownershipMovesVersion")
            hello["fence"] = fence.id
        }
        try await ws.send(.string(String(decoding: try JSONSerialization.data(withJSONObject: hello), as: UTF8.self)))
        while !Task.isCancelled && owner == generation {
            let frame = try await ws.receive()
            guard owner == generation else { return }
            let text: String
            switch frame { case .string(let s): text = s; case .data(let d): text = String(decoding: d, as: UTF8.self); @unknown default: continue }
            try await execute(drive("frame", text), owner: owner, frame: text)
        }
    }
    private func deliver(_ result: Any) async throws {
        let json = String(decoding: try JSONSerialization.data(withJSONObject: result), as: UTF8.self)
        NotificationCenter.default.post(name: .syncDidApply, object: SyncApplyResult(json: json))
        // Remote changes can announce images this device has yet to download.
        if (result as? [String: Any])?["filesChanged"] as? Bool == true { nudge() }
    }
    private func object(_ kind: String, _ id: String, account: SyncAccount, method: String = "GET", body: Data? = nil) async throws -> Data {
        if method != "GET", !ready || socket == nil { throw URLError(.networkConnectionLost) }
        return try await request(server: account.server, path: SyncConfiguration.path(kind) + id, token: account.token, method: method, body: body, binary: true)
    }
    private func push() async throws {
        let owner = generation
        let state = try await localStatus()
        try checkCurrent(owner)
        pending = state["pending"] as? Int ?? 0
        guard ready, engine != nil else { return }
        let rows = try await command("sync_outbox", ["limitBytes": SyncConfiguration.integer("PUSH_BATCH_BYTES"), "generation": databaseGeneration])
        do {
            guard owner == generation, !Task.isCancelled else { throw CancellationError() }
            try await execute(drive("push", rows), owner: owner)
        } catch {
            if owner == generation, !Task.isCancelled { socket?.cancel(with: .goingAway, reason: nil) }
            throw error
        }
    }

}

struct SyncApplyResult: Sendable { let json: String }

extension Notification.Name { static let syncDidApply = Notification.Name("memnoter.syncDidApply") }

private func nativeDeriveKey(passphrase: String, salt: [UInt8]) -> [UInt8] {
    Array(syncDeriveKey(passphrase: passphrase, salt: Data(salt)))
}
/// Off the main actor: a 100 MB file takes a noticeable moment.
private func nativeCrypt(key: [UInt8], doc: String, bytes: Data, decrypt: Bool) async throws -> Data {
    try await Task.detached(priority: .utility) { try syncCrypt(key: Data(key), doc: doc, bytes: bytes, decrypt: decrypt) }.value
}

/// Each image retains its own retry deadline, so a missing or broken image
/// cannot block unrelated work. Pending rows remain durable in the Rust core.
@MainActor final class SyncFileTransfers {
    private let command: @MainActor (String, [String: Any]) async throws -> Any
    private let readFile: @MainActor (String) async throws -> Data
    /// Stores a download (file, module, type, bytes, generation) and returns the core's JSON reply.
    private let storeFile: @MainActor (String, String, String, Data, String) async throws -> String
    private let object: @MainActor (String, SyncAccount, Data?) async throws -> Data
    private let deleteObject: @MainActor (String, SyncAccount) async throws -> Void
    private let isCurrent: @MainActor (UUID) -> Bool
    private let onFile: @MainActor (String, String) async throws -> Void
    private let onError: @MainActor (Error) -> Void
    private var policy = SyncFilePolicy()
    private var now: UInt64 { UInt64(Date().timeIntervalSince1970 * 1000) }
    private var awaitingUpload: [String: (deadline: UInt64, attempts: Int)] = [:]
    var nextDelay: UInt64? {
        let timestamp = now
        let uploadDelay = awaitingUpload.values.map(\.deadline).min().map { $0 > timestamp ? $0 - timestamp : 0 }
        return [policy.nextDelay(nowMs: timestamp), uploadDelay].compactMap { $0 }.min()
    }
    init(command: @escaping @MainActor (String, [String: Any]) async throws -> Any,
         readFile: @escaping @MainActor (String) async throws -> Data,
         storeFile: @escaping @MainActor (String, String, String, Data, String) async throws -> String,
         object: @escaping @MainActor (String, SyncAccount, Data?) async throws -> Data,
         deleteObject: @escaping @MainActor (String, SyncAccount) async throws -> Void,
         isCurrent: @escaping @MainActor (UUID) -> Bool,
         onFile: @escaping @MainActor (String, String) async throws -> Void,
         onError: @escaping @MainActor (Error) -> Void) {
        self.command = command; self.readFile = readFile; self.storeFile = storeFile; self.object = object; self.deleteObject = deleteObject; self.isCurrent = isCurrent
        self.onFile = onFile; self.onError = onError
    }
    func reset() { policy = SyncFilePolicy(); awaitingUpload.removeAll() }
    private func attempt(_ id: String, fileId: String, generation: String, owner: UUID, transfer: () async throws -> Void) async throws {
        guard policy.ready(id: id, nowMs: now), (awaitingUpload[id]?.deadline ?? 0) <= now else { return }
        do {
            try await transfer()
            try Task.checkCancellation()
            guard isCurrent(owner) else { return }
            policy.completed(id: id)
            awaitingUpload.removeValue(forKey: id)
        } catch {
            try Task.checkCancellation()
            if let failure = error as? SyncHTTPFailure, [401, 426].contains(failure.status) { throw failure }
            if let failure = error as? SyncHTTPFailure, failure.status == 410 {
                guard isCurrent(owner) else { return }
                _ = try await command("sync_file_gone", ["fileId": fileId, "generation": generation])
                awaitingUpload.removeValue(forKey: id)
                policy.completed(id: id)
                return
            }
            // The note and its immutable assets travel independently. A new
            // revision may be announced just before the image upload finishes.
            if (error as? SyncHTTPFailure)?.status == 404 {
                let attempts = min(5, (awaitingUpload[id]?.attempts ?? 0) + 1)
                let delay = min(UInt64(30_000), UInt64(2_000) << (attempts - 1))
                awaitingUpload[id] = (now + delay, attempts)
            } else {
                awaitingUpload.removeValue(forKey: id)
                policy.failed(id: id, nowMs: now)
                onError(error)
            }
        }
    }
    func run(account: SyncAccount, owner: UUID) async throws {
        let state = try await command("sync_status", [:]) as? [String: Any] ?? [:]
        let databaseGeneration = state["generation"] as? String ?? ""
        let uploads = try await command("sync_pending_uploads", ["generation": databaseGeneration]) as? [String] ?? []
        let deletes = try await command("sync_pending_deletes", ["generation": databaseGeneration]) as? [String] ?? []
        let downloads = try await command("sync_missing_files", ["generation": databaseGeneration]) as? [[String: String]] ?? []
        guard isCurrent(owner) && !Task.isCancelled else { return }
        let pending = Set(uploads.map { "upload:" + $0 } + deletes.map { "delete:" + $0 } + downloads.compactMap { file in
            file["fileId"].map { "download:" + $0 }
        })
        policy.retain(pending: Array(pending))
        awaitingUpload = awaitingUpload.filter { pending.contains($0.key) }
        for id in uploads {
            guard isCurrent(owner) && !Task.isCancelled else { return }
            try await attempt("upload:" + id, fileId: id, generation: databaseGeneration, owner: owner) {
                let bytes = try await readFile(id)
                guard isCurrent(owner) && !Task.isCancelled else { return }
                let blob = try await nativeCrypt(key: account.key, doc: SyncConfiguration.text("fileAadPrefix") + id, bytes: bytes, decrypt: false)
                guard isCurrent(owner) && !Task.isCancelled else { return }
                _ = try await object(id, account, blob)
                guard isCurrent(owner) && !Task.isCancelled else { return }
                _ = try await command("sync_upload_done", ["fileId": id, "generation": databaseGeneration])
            }
        }
        for id in deletes {
            guard isCurrent(owner) && !Task.isCancelled else { return }
            try await attempt("delete:" + id, fileId: id, generation: databaseGeneration, owner: owner) {
                try await deleteObject(id, account)
                guard isCurrent(owner) && !Task.isCancelled else { return }
                _ = try await command("sync_delete_done", ["fileId": id, "generation": databaseGeneration])
            }
        }
        for file in downloads {
            guard isCurrent(owner) && !Task.isCancelled else { return }
            guard let id = file["fileId"], let module = file["moduleId"] else { throw SyncFailure(message: "Invalid missing-image record from core") }
            try await attempt("download:" + id, fileId: id, generation: databaseGeneration, owner: owner) {
                let blob = try await object(id, account, nil)
                let bytes = try await nativeCrypt(key: account.key, doc: SyncConfiguration.text("fileAadPrefix") + id, bytes: blob, decrypt: true)
                guard isCurrent(owner) && !Task.isCancelled else { return }
                let json = try await storeFile(id, module, file["fileType"] ?? "", bytes, databaseGeneration)
                try await onFile(module, json)
            }
        }
    }
}
