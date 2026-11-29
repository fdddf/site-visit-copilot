import AVFoundation
import Observation
import OSLog
import SwiftUI

/// Records the conversation while the worker keeps taking photos, also when the phone is locked.
@Observable
final class ConversationRecorder {
    /// 45 minutes at 32 kbit/s are about 11 MB. The server accepts 14 MB.
    static let maximumDuration: TimeInterval = 45 * 60
    static let settings: [String: Any] = [
        AVFormatIDKey: kAudioFormatMPEG4AAC, AVSampleRateKey: 24_000, AVNumberOfChannelsKey: 1, AVEncoderBitRateKey: 32_000,
    ]
    private(set) var isRecording = false
    private(set) var elapsed: TimeInterval = 0
    let live = LiveTranscriber()
    @ObservationIgnored private var recorder: AVAudioRecorder?
    @ObservationIgnored private var demo: Task<Void, Never>?
    @ObservationIgnored private var save: ((Data) throws -> Void)?
    @ObservationIgnored private weak var store: FieldStore?
    @ObservationIgnored private weak var guide: VoiceGuide?

    /// Returns a message if it couldn't start.
    func start(visitID: String, consentAt: Date, store: FieldStore, guide: VoiceGuide) async -> String? {
        guard !isRecording else { return nil }
        if let recording = DemoMedia.recording {
            startDemo(recording, visitID: visitID, consentAt: consentAt, store: store, guide: guide)
            return nil
        }
        guard await AVAudioApplication.requestRecordPermission() else { return String(localized: "Allow microphone access in Settings to record.") }
        // The sheet may have been closed while iOS asked for permission.
        guard !Task.isCancelled, !isRecording else { return nil }
        guide.isMuted = true
        let url = URL.temporaryDirectory.appending(path: UUID().uuidString + ".m4a")
        do {
            let session = AVAudioSession.sharedInstance()
            try session.setCategory(.record, mode: .default)
            try session.setAllowHapticsAndSystemSoundsDuringRecording(true)
            try session.setActive(true)
            let recorder = try AVAudioRecorder(url: url, settings: Self.settings)
            guard recorder.record(forDuration: Self.maximumDuration) else { throw CocoaError(.fileWriteUnknown) }
            // Readable while the phone is locked, because the recording continues then.
            try FileManager.default.setAttributes([.protectionKey: FileProtectionType.completeUntilFirstUserAuthentication], ofItemAtPath: url.path)
            self.recorder = recorder
        } catch {
            Logger(subsystem: "com.mzjpg.sitevisit", category: "conversation").error("Recording failed to start: \(error)")
            guide.isMuted = false
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            return String(localized: "The recording couldn't start. Please try again.")
        }
        self.store = store
        self.guide = guide
        save = { [weak store] in try store?.add($0, kind: .conversation, visitID: visitID, consentAt: consentAt) }
        elapsed = 0
        isRecording = true
        live.start(store: store)
        Task { await watch() }
        return nil
    }

    /// Only in the simulator: a prepared recording, and the microphone stays off.
    private func startDemo(_ recording: URL, visitID: String, consentAt: Date, store: FieldStore, guide: VoiceGuide) {
        guide.isMuted = true
        self.guide = guide
        self.store = store
        isRecording = true
        live.start(store: store)
        let start = Date.now
        demo = Task {
            while !Task.isCancelled {
                elapsed = Date.now.timeIntervalSince(start)
                try? await Task.sleep(for: .milliseconds(500))
            }
        }
        save = { [weak store] _ in try store?.add(Data(contentsOf: recording), kind: .conversation, visitID: visitID, consentAt: consentAt) }
    }

    private func watch() async {
        while isRecording, let recorder {
            guard recorder.isRecording else {
                // A phone call or the time limit ended it. What was recorded until then is kept.
                stop()
                store?.message = String(localized: "The recording has ended. Everything up to now is saved. Start a new one if you're still talking.")
                return
            }
            elapsed = recorder.currentTime
            try? await Task.sleep(for: .milliseconds(500))
        }
    }

    func stop() {
        if isRecording, let demo {
            demo.cancel()
            self.demo = nil
            isRecording = false
            live.stop()
            guide?.isMuted = false
            do { try save?(Data()) } catch { store?.message = error.localizedDescription }
            save = nil
            return
        }
        guard isRecording, let recorder else { return }
        isRecording = false
        self.recorder = nil
        live.stop()
        recorder.stop()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        guide?.isMuted = false
        do {
            try save?(Data(contentsOf: recorder.url))
            // Only deleted once it has been saved with the visit.
            try? FileManager.default.removeItem(at: recorder.url)
        } catch {
            store?.message = String(localized: "The recording couldn't be saved: \(error.localizedDescription)")
        }
        save = nil
    }
}

/// Recording a private conversation without everyone's agreement can be a crime in Germany, so this always comes first.
struct ConsentSheet: View {
    @Environment(FieldStore.self) private var store
    @Environment(VoiceGuide.self) private var guide
    @Environment(ConversationRecorder.self) private var conversation
    @Environment(\.dismiss) private var dismiss
    let visitID: String
    let onStart: () -> Void
    @State private var hasAgreed = false
    @State private var isStarting = false
    @State private var problem: String?
    @State private var starting: Task<Void, Never>?

    var body: some View {
        NavigationStack {
            List {
                Section("Say this to everyone in the room") {
                    Text("“May I record our conversation? AI services turn it into text and translate it, so that nothing gets forgotten. You can say no. You can also ask me to stop or delete it at any time.”")
                        .font(.title3)
                        .padding(.vertical, 6)
                }
                Section {
                    Toggle("Everyone has agreed", isOn: $hasAgreed).font(.headline).frame(minHeight: 48)
                } footer: {
                    Text("Your confirmation is saved with the time. If someone joins later, ask them too. If anyone says no, don't record. Use a voice note after the conversation instead.")
                }
                if let problem { Text(problem).foregroundStyle(.attention) }
            }
            .navigationTitle("Record the conversation")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .safeAreaInset(edge: .bottom) {
                Button("Start recording", systemImage: "record.circle") {
                    isStarting = true
                    starting = Task {
                        problem = await conversation.start(visitID: visitID, consentAt: .now, store: store, guide: guide)
                        isStarting = false
                        if problem == nil, conversation.isRecording {
                            onStart()
                            dismiss()
                        }
                    }
                }
                .buttonStyle(.primary)
                .disabled(!hasAgreed || isStarting)
                .padding()
                .background(.bar)
            }
        }
        .onDisappear { if !conversation.isRecording { starting?.cancel() } }
    }
}

/// Always visible while recording, also over the camera.
struct RecordingBar: View {
    @Environment(ConversationRecorder.self) private var conversation
    var note: LocalizedStringKey?
    var opensText = true
    @State private var isShowingText = false

    var body: some View {
        HStack(spacing: 10) {
            Image(systemName: "record.circle.fill").foregroundStyle(.red).accessibilityHidden(true)
            VStack(alignment: .leading, spacing: 2) {
                Text("Recording \(Duration.seconds(conversation.elapsed).formatted(.time(pattern: .minuteSecond)))").font(.headline.monospacedDigit())
                if let note { Text(note).font(.caption) }
            }
            Spacer(minLength: 0)
            if opensText {
                Button { isShowingText = true } label: { Image(systemName: "captions.bubble").font(.title3).frame(minWidth: 44, minHeight: 44) }
                    .accessibilityLabel("Live text and translation")
                    .sheet(isPresented: $isShowingText) { LiveSheet() }
            }
            Button("Stop") { conversation.stop() }.font(.headline).frame(minWidth: 60, minHeight: 44)
        }
    }
}
