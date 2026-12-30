import PhotosUI
import SwiftUI
import UniformTypeIdentifiers

/// The sheet, and the word on how a send ended once it has closed.
struct FeedbackPresentation: ViewModifier {
    let model: FeedbackModel
    let account: String?
    @Binding var presented: Bool
    @State private var notice: FeedbackOutcome?

    private var title: String {
        switch notice {
        case .sent?: "Thank you, your message was sent"
        case .videoNotSent?: FeedbackModel.videoFailedText
        default: "Your message was not sent"
        }
    }

    func body(content: Content) -> some View {
        content
            .sheet(isPresented: $presented, onDismiss: {
                model.cancelVideoUpload()
                announce()
            }) { FeedbackView(model: model, account: account) }
            // Finished after its sheet was closed.
            .onChange(of: model.outcome) { if !presented { announce() } }
            .alert(title, isPresented: Binding(get: { notice != nil }, set: { if !$0 { notice = nil } })) {
                Button("OK") { notice = nil }
            } message: {
                if notice != .sent { Text("It is kept under Contact us.") }
            }
    }

    private func announce() {
        guard let outcome = model.outcome else { return }
        notice = outcome
        model.outcome = nil
    }
}

struct FeedbackView: View {
    @Bindable var model: FeedbackModel
    /// The sync account's address, which the email field starts from.
    let account: String?
    @Environment(\.dismiss) private var dismiss
    @Environment(\.openURL) private var openURL
    @FocusState private var focus: Field?
    @State private var choosingPhoto = false
    @State private var choosingFile = false
    @State private var photo: PhotosPickerItem?
    @State private var thumbnail: UIImage?
    @State private var mailProblem: String?

    private enum Field { case message, email }

    private var email: Binding<String> {
        Binding(get: { model.email(account: account) }, set: { model.editEmail($0, account: account) })
    }
    private var app: FeedbackApp { .current }
    private var uploading: Bool { model.sending && model.progress != nil }
    private var problem: String? {
        if let problem = model.attachmentProblem ?? mailProblem { return problem }
        if model.videoFailed {
            return [FeedbackModel.videoFailedText, model.error].compactMap { $0 }.filter { !$0.isEmpty }.joined(separator: "\n")
        }
        return uploading ? nil : model.error
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("What happened, or what would you like to see?", text: $model.draft.message, axis: .vertical)
                        .lineLimit(5...12)
                        .focused($focus, equals: .message)
                        .accessibilityLabel("Message")
                        .disabled(model.locked)
                }
                Section {
                    TextField("Email, if you'd like a reply", text: email)
                        .keyboardType(.emailAddress)
                        .textContentType(.emailAddress)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled()
                        .focused($focus, equals: .email)
                        .accessibilityLabel("Email (optional)")
                        .disabled(model.locked)
                }
                attachments
                Section {
                    if uploading, let progress = model.progress {
                        ProgressView(value: progress) { Text("Uploading \(Int(progress * 100))%") }
                    }
                    if model.error != nil && !model.videoFailed {
                        Button("Email instead", action: emailInstead)
                    }
                } footer: {
                    // Everything the sheet has to say goes here.
                    Text(problem ?? (uploading ? "Message sent. Closing cancels the video." : "Includes app version and system"))
                        .foregroundStyle(problem == nil ? Color.secondary : Color.red)
                        .accessibilityHint("Memnoter \(app.version) on \(app.platform)")
                }
            }
            .navigationTitle("Contact us")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } }
                ToolbarItem(placement: .confirmationAction) {
                    if model.sending {
                        ProgressView().accessibilityLabel("Sending")
                    } else {
                        Button(model.videoFailed ? "Retry" : "Send", action: send)
                            .keyboardShortcut(.return, modifiers: .command)
                            .disabled(!model.canSend)
                    }
                }
            }
        }
        .tint(Color("BrandAccent"))
        .photosPicker(isPresented: $choosingPhoto, selection: $photo, matching: .any(of: [.images, .videos]),
                      preferredItemEncoding: .compatible)
        .fileImporter(isPresented: $choosingFile, allowedContentTypes: FeedbackFiles.pickableTypes) { result in
            switch result {
            case .success(let url): Task { await model.attach { try await FeedbackFiles.load(file: url) } }
            case .failure(let error): model.attachmentProblem = error.localizedDescription
            }
        }
        .onChange(of: photo) { _, item in
            guard let item else { return }
            photo = nil
            Task { await model.attach { try await FeedbackFiles.load(item) } }
        }
        .task(id: model.draft.screenshot?.id) {
            guard let data = model.draft.screenshot?.data, let image = UIImage(data: data), image.size.height > 0 else {
                thumbnail = nil
                return
            }
            thumbnail = await image.byPreparingThumbnail(ofSize: CGSize(width: image.size.width * 132 / image.size.height, height: 132))
        }
        .onChange(of: model.outcome) { _, outcome in
            // A sent message is announced once the sheet has gone. A failure shows here.
            if outcome == .sent { dismiss() } else if outcome != nil { model.outcome = nil }
        }
        .onChange(of: problem) { _, problem in
            guard let problem else { return }
            // The keyboard would cover it.
            focus = nil
            AccessibilityNotification.Announcement(problem).post()
        }
        .onAppear {
            model.attachmentProblem = nil
            focus = model.locked ? nil : .message
        }
    }

    private var attachments: some View {
        Section {
            if model.draft.screenshot != nil {
                HStack {
                    // A label, so its text starts where the other rows' does.
                    Label {
                        Text("Screenshot")
                    } icon: {
                        ZStack { if let thumbnail { Image(uiImage: thumbnail).resizable().scaledToFit() } }
                            .frame(width: 28, height: 40)
                            .accessibilityHidden(true)
                    }
                    Spacer()
                    remove("Remove screenshot", disabled: model.locked) { model.removeScreenshot() }
                }
            }
            if let video = model.draft.video {
                HStack {
                    Label("Video, \(Int64(video.size).formatted(.byteCount(style: .file)))", systemImage: "film")
                    Spacer()
                    remove("Remove video", disabled: model.sending) { model.removeVideo() }
                }
            }
            if model.loading > 0 { Label { Text("Adding…") } icon: { ProgressView() } }
            if model.draft.screenshot == nil || model.draft.video == nil {
                Menu {
                    // The keyboard would come back over what was added.
                    Button { focus = nil; choosingPhoto = true } label: { Label("Photo Library", systemImage: "photo.on.rectangle") }
                    Button { focus = nil; choosingFile = true } label: { Label("Choose File", systemImage: "folder") }
                } label: {
                    Label(model.draft.screenshot != nil ? "Add video"
                          : model.draft.video != nil ? "Add screenshot" : "Add screenshot or video",
                          systemImage: "paperclip")
                        // Without these, large text is cut off mid-word.
                        .multilineTextAlignment(.leading)
                        .fixedSize(horizontal: false, vertical: true)
                        // A menu otherwise opens only from its text, not the whole row.
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .contentShape(Rectangle())
                }
                .disabled(model.locked || model.loading > 0)
            }
        } footer: {
            if model.draft.video == nil { Text("A video is very helpful for understanding what went wrong.") }
        }
    }

    private func remove(_ label: String, disabled: Bool, action: @escaping @MainActor () -> Void) -> some View {
        Button(role: .destructive, action: action) { Image(systemName: "trash") }
            .buttonStyle(.borderless)
            .accessibilityLabel(label)
            .disabled(disabled)
    }

    private func send() {
        mailProblem = nil
        // How it went shows below the fields, where the keyboard is.
        focus = nil
        // Not tied to the sheet: a message on its way still arrives after it closes.
        Task { await model.send(account: account, app: app) }
    }

    private func emailInstead() {
        guard let url = model.emailURL(account: account, app: app) else { return }
        openURL(url) { accepted in
            Task { @MainActor in mailProblem = accepted ? nil : "No mail app is set up. Write to hello@memnoter.com." }
        }
    }
}
