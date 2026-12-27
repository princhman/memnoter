import SwiftUI

struct SyncSettingsView: View {
    @Bindable var sync: SyncClient
    private let server = SyncConfiguration.defaultServer
    @State private var email = ""
    @State private var code = ""
    @State private var passphrase = ""
    @State private var confirm = ""
    @State private var token = ""
    @State private var user = ""
    @State private var isNew = false
    @State private var step = 0
    @State private var devCode: String?
    @State private var busy = false
    @State private var error: String?
    @State private var confirmingAccountDeletion = false
    @State private var accountDeleted = false
    @State private var confirmingReset = false
    private var passphraseHint: String? {
        guard isNew else { return nil }
        let minimum = SyncConfiguration.integer("PASSPHRASE_MIN_LENGTH")
        if passphrase.utf16.count < minimum { return "Use at least \(minimum) characters." }
        if confirm.isEmpty { return "Repeat your passphrase to confirm it." }
        if confirm != passphrase { return "The passphrases don’t match." }
        return nil
    }

    var body: some View {
        Section("Sync") {
            if let account = sync.account {
                VStack(alignment: .leading, spacing: 4) {
                    Text(verbatim: account.email)
                    if sync.status != "Up to date" {
                        Text(sync.status).foregroundStyle(.secondary)
                    }
                    if sync.pending > 0 {
                        Text(sync.pending == 1 ? "1 pending change" : "\(sync.pending) pending changes")
                    }
                    if let date = sync.lastSynced {
                        Text("Last synced \(date.formatted(date: .abbreviated, time: .shortened))")
                            .font(.caption).foregroundStyle(.secondary)
                    }
                }
                .fixedSize(horizontal: false, vertical: true)
                if let message = error ?? sync.error { Text(message).foregroundStyle(.red) }
                if !sync.ownershipQuarantined {
                    Button { run { try await sync.syncNow() } } label: {
                        if sync.isSyncingNow { ProgressView("Syncing…") }
                        else { Label("Sync now", systemImage: "arrow.triangle.2.circlepath") }
                    }.disabled(sync.isSyncingNow)
                    Button("Sign out") { run { try await sync.signOut() } }
                    Text("Your notes stay on this device. The cloud copy is untouched.")
                        .font(.caption).foregroundStyle(.secondary)
                    Button("Delete account", role: .destructive) { confirmingAccountDeletion = true }
                    Text("This removes your sync account and its cloud data. To delete only the cloud copy, use Delete cloud data in desktop Settings.")
                        .font(.caption).foregroundStyle(.secondary)
                }
            } else if sync.ownershipQuarantined {
                Text(sync.status)
            } else {
                if step == 0 {
                    Text("Keep your notes up to date across devices. Notes are end-to-end encrypted.")
                        .foregroundStyle(.secondary)
                    TextField("Email", text: $email).keyboardType(.emailAddress).textInputAutocapitalization(.never).autocorrectionDisabled()
                    Button("Send sign-in code") { run {
                        let result = try await sync.api(server, SyncConfiguration.path("authStart"), method: "POST", body: ["email": email])
                        devCode = result["devCode"] as? String; step = 1
                    } }.disabled(email.isEmpty)
                } else if step == 1 {
                    Text("Enter the code sent to \(email).")
                    if let devCode { Text("Development code: \(devCode)") }
                    TextField("6-digit code", text: $code).keyboardType(.numberPad).textContentType(.oneTimeCode)
                    Button("Continue") { run {
                        (token, user, isNew) = try await sync.signIn(server: server, email: email, code: code)
                        step = 2
                    } }
                } else {
                    Text(isNew ? "Create a sync passphrase" : "Enter your sync passphrase")
                    Text("This encrypts your notes before they leave this device. It is never sent to the server. Keep it safe. Without it, the cloud copy cannot be recovered.")
                        .font(.caption).foregroundStyle(.secondary)
                    SecureField("Sync passphrase", text: $passphrase)
                    if isNew {
                        SecureField("Confirm passphrase", text: $confirm)
                        if let passphraseHint {
                            Text(passphraseHint).font(.caption).foregroundStyle(.secondary)
                        }
                    } else {
                        Button("Forgot your passphrase?") { confirmingReset = true }
                    }
                    Button("Turn on sync") { run {
                        try await sync.unlock(server: server, email: email, token: token, user: user, passphrase: passphrase)
                        passphrase = ""; confirm = ""; token = ""; step = 0
                    } }.disabled(passphrase.isEmpty || passphraseHint != nil)
                }
                if step > 0 { Button("Back") { step = 0; token = ""; code = ""; passphrase = ""; confirm = ""; error = nil } }
            }
            if sync.account == nil, let message = error ?? sync.error { Text(message).foregroundStyle(.red) }
        }.disabled(busy)
            .alert("Delete sync account for \(email)?", isPresented: $confirmingReset) {
                Button("Cancel", role: .cancel) {}
                Button("Delete sync account", role: .destructive) { run {
                    try await sync.deleteVerifiedAccount(server: server, token: token)
                    code = ""; devCode = nil; step = 0
                    token = ""; user = ""; passphrase = ""; confirm = ""
                    accountDeleted = true
                } }
            } message: {
                Text("This permanently deletes the encrypted cloud copy and signs out every device. Local notes stay on your devices. You can then sign up again with a new passphrase.")
            }
            .alert("Delete sync account?", isPresented: $confirmingAccountDeletion) {
                Button("Cancel", role: .cancel) {}
                Button("Delete account", role: .destructive) { run {
                    try await sync.deleteAccount()
                    code = ""; devCode = nil; step = 0
                    accountDeleted = true
                } }
            } message: {
                Text("This permanently deletes your sync account and all cloud notes, files and review history. Every device will be signed out. Local copies stay on your devices. Back them up first.")
            }
            .alert("Sync account deleted", isPresented: $accountDeleted) {
                Button("OK", role: .cancel) {}
            } message: {
                Text("Your notes are still on this device.")
            }
    }
    private func run(_ operation: @escaping @MainActor () async throws -> Void) {
        busy = true; error = nil
        Task { defer { busy = false }; do { try await operation() } catch { self.error = error.localizedDescription } }
    }
}
