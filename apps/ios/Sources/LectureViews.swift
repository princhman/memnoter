import SwiftUI

/// Starts a lecture in the given module, or stops the one being recorded.
struct LectureControl: View {
    let recorder: LectureRecorder
    var moduleId: String?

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
                }.fixedSize()
            }
            .accessibilityLabel("Stop recording")
            .accessibilityValue(recorder.interrupted ? "Paused at \(elapsed)" : elapsed)
        } else {
            Button { Task { await recorder.start(moduleId: moduleId) } } label: { Image(systemName: "waveform") }
                .accessibilityLabel("Record lecture")
        }
    }
}

/// The recorder's messages, shown over whichever screen is open.
struct LectureNotices: ViewModifier {
    let store: AppStore
    @State private var opened: LibraryDocument?
    @Environment(\.openURL) private var openURL

    func body(content: Content) -> some View {
        if let recorder = store.lecture, let client = store.client {
            content
                .overlay(alignment: .bottom) {
                    if let saved = recorder.saved.first {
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
                    StandaloneDocumentReader(client: client, directory: store.directory, preferences: store.preferences, document: document)
                }
                .alert("Lecture recording", isPresented: Binding(get: { recorder.notice != nil }, set: { if !$0 { recorder.notice = nil } })) {
                    Button("OK") {}
                } message: { Text(recorder.notice ?? "") }
                .alert("Memnoter can't use the microphone", isPresented: Binding(get: { recorder.permissionDenied }, set: { recorder.permissionDenied = $0 })) {
                    Button("Open Settings") {
                        if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) }
                    }
                    Button("Cancel", role: .cancel) {}
                } message: { Text("To record lectures, allow Microphone in iOS Settings.") }
        } else { content }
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
