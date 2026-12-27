import SwiftUI

/// Starts a lecture in the given module, or stops the one being recorded.
struct LectureControl: View {
    let recorder: LectureRecorder
    var moduleId: String?
    /// Sized like its neighbours in the iPad's note tools.
    var inGroup = false

    private var elapsed: String {
        let hours = recorder.seconds / 3600, minutes = recorder.seconds / 60 % 60, seconds = recorder.seconds % 60
        return hours > 0 ? String(format: "%d:%02d:%02d", hours, minutes, seconds) : String(format: "%d:%02d", minutes, seconds)
    }

    var body: some View {
        if recorder.active != nil {
            Button { recorder.stop() } label: {
                HStack(spacing: 5) {
                    Image(systemName: "stop.fill").foregroundStyle(.red)
                    Text(elapsed).font(.subheadline).monospacedDigit()
                        .foregroundStyle(recorder.interrupted ? .secondary : .primary)
                }.fixedSize().frame(height: inGroup ? 44 : nil).contentShape(Rectangle())
            }
            .accessibilityLabel("Stop recording")
            .accessibilityValue(recorder.interrupted ? "Paused at \(elapsed)" : elapsed)
        } else {
            Button { Task { await recorder.start(moduleId: moduleId) } } label: {
                Image(systemName: "waveform").frame(width: inGroup ? 28 : nil, height: inGroup ? 44 : nil).contentShape(Rectangle())
            }
                .accessibilityLabel("Record lecture")
        }
    }
}

/// The recorder's messages, shown over whichever screen is open.
struct LectureNotices: ViewModifier {
    let store: AppStore
    @State private var opened: LibraryDocument?
    @Environment(\.openURL) private var openURL

    // One view tree whether or not the recorder exists yet, so it appearing
    // after launch does not rebuild the screen beneath.
    func body(content: Content) -> some View {
        let recorder = store.lecture
        content
            .overlay(alignment: .bottom) {
                if let recorder, let client = store.client, let saved = recorder.saved.first {
                    HStack(spacing: 12) {
                        Text("\(saved.name) saved to Files").font(.subheadline).lineLimit(2)
                        Button("Open") { open(saved, recorder: recorder, client: client) }
                            .font(.subheadline.weight(.semibold))
                    }
                    .padding(.horizontal, 18).padding(.vertical, 12)
                    .background(.regularMaterial, in: Capsule())
                    .padding(.horizontal, 16).padding(.bottom, 12)
                    .task(id: saved.id) {
                        try? await Task.sleep(for: .seconds(8))
                        if !Task.isCancelled { recorder.saved.removeAll { $0 == saved } }
                    }
                }
            }
            .fullScreenCover(item: $opened) { document in
                if let client = store.client {
                    StandaloneDocumentReader(client: client, directory: store.directory, preferences: store.preferences, document: document)
                }
            }
            .alert("Lecture recording", isPresented: Binding(get: { recorder?.notice != nil }, set: { if !$0 { recorder?.notice = nil } })) {
                Button("OK") {}
            } message: { Text(recorder?.notice ?? "") }
            .alert("Memnoter can't use the microphone", isPresented: Binding(get: { recorder?.permissionDenied == true }, set: { recorder?.permissionDenied = $0 })) {
                Button("Open Settings") {
                    if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                }
                Button("Cancel", role: .cancel) {}
            } message: { Text("To record lectures, allow Microphone in iOS Settings.") }
    }

    private func open(_ saved: LectureRecorder.Saved, recorder: LectureRecorder, client: CoreClient) {
        Task {
            do {
                let files: [LibraryDocument] = try await client.call("list_documents", Empty())
                recorder.saved.removeAll { $0 == saved }
                guard let file = files.first(where: { $0.id == saved.id }) else {
                    store.error = "The recording is no longer in Files."
                    return
                }
                opened = file
            } catch { store.error = error.localizedDescription }
        }
    }
}
