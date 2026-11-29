import AVFoundation
import Observation
import OSLog
import SwiftUI

@Observable
final class Recorder {
    enum Phase: Equatable { case idle, recording, recorded, denied }
    static let maximumDuration: TimeInterval = 120
    private(set) var phase = Phase.idle
    private(set) var elapsed: TimeInterval = 0
    var error: String?
    let live = LiveTranscriber()
    @ObservationIgnored private var recorder: AVAudioRecorder?
    /// Set when the worker leaves. Permission may be granted only after that, and then nothing may be recorded.
    @ObservationIgnored private var isClosed = false
    @ObservationIgnored private let url = URL.temporaryDirectory.appending(path: UUID().uuidString + ".wav")

    /// Without a store there is no live text.
    func start(store: FieldStore? = nil) async {
        error = nil
        let isAllowed = await AVAudioApplication.requestRecordPermission()
        guard !isClosed, phase != .recording else { return }
        guard isAllowed else { return phase = .denied }
        do {
            let session = AVAudioSession.sharedInstance()
            // .spokenAudio is for playback only: combined with .record, iOS refuses it with error -50.
            try session.setCategory(.record, mode: .default)
            try session.setActive(true)
            // The speech service takes 16-bit mono WAV, so nothing has to be converted later.
            let recorder = try AVAudioRecorder(url: url, settings: [
                AVFormatIDKey: kAudioFormatLinearPCM, AVSampleRateKey: 24_000, AVNumberOfChannelsKey: 1,
                AVLinearPCMBitDepthKey: 16, AVLinearPCMIsFloatKey: false, AVLinearPCMIsBigEndianKey: false,
            ])
            guard recorder.record(forDuration: Self.maximumDuration) else { throw CocoaError(.fileWriteUnknown) }
            self.recorder = recorder
            elapsed = 0
            phase = .recording
            if let store { live.start(store: store) }
            while phase == .recording {
                // Also ends here when a phone call or the time limit stops the recording.
                guard recorder.isRecording else { return stop() }
                elapsed = recorder.currentTime
                try? await Task.sleep(for: .milliseconds(200))
            }
        } catch {
            Logger(subsystem: "com.mzjpg.sitevisit", category: "recorder").error("Recording failed to start: \(error)")
            try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
            self.error = String(localized: "The recording couldn't start. Please try again.")
            phase = .idle
        }
    }
    func stop() {
        guard phase == .recording else { return }
        live.stop()
        recorder?.stop()
        recorder = nil
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
        phase = .recorded
    }
    func close() {
        isClosed = true
        discard()
    }
    func data() throws -> Data { try Data(contentsOf: url) }
    func discard() {
        stop()
        try? FileManager.default.removeItem(at: url)
        phase = .idle
    }
}

struct RecorderView: View {
    @Environment(FieldStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let visitID: String
    let taskID: String?
    let prompt: String
    @State private var recorder = Recorder()

    var body: some View {
        NavigationStack {
            VStack(spacing: 24) {
                Text(prompt).font(.title3).multilineTextAlignment(.center)
                Text(Duration.seconds(recorder.elapsed), format: .time(pattern: .minuteSecond))
                    .font(.system(size: 40, weight: .semibold).monospacedDigit())
                    .accessibilityLabel("Recording time")
                if recorder.phase == .recording || recorder.phase == .recorded { LiveTextView(live: recorder.live) }
                if recorder.phase == .denied { Text("Allow microphone access in Settings to record notes.").foregroundStyle(.attention) }
                if let error = recorder.error { Text(error).foregroundStyle(.attention) }
                if recorder.phase == .idle || recorder.phase == .denied { Spacer(minLength: 0) }
                switch recorder.phase {
                case .idle, .denied:
                    Button("Start recording", systemImage: "mic.fill") { Task { await recorder.start(store: store) } }.buttonStyle(.primary)
                case .recording:
                    Button("Stop", systemImage: "stop.fill") { recorder.stop() }.buttonStyle(.primary)
                case .recorded:
                    Button("Save note", systemImage: "checkmark", action: save).buttonStyle(.primary)
                    Button("Record again") { recorder.discard() }.frame(minHeight: 44)
                }
            }
            .padding(24)
            .navigationTitle("Voice note")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
        }
        .presentationDetents([.large])
        .interactiveDismissDisabled(recorder.phase == .recording || recorder.phase == .recorded)
        .onDisappear { recorder.close() }
        .sensoryFeedback(.start, trigger: recorder.phase == .recording) { _, isRecording in isRecording }
    }

    private func save() {
        do {
            try store.add(recorder.data(), kind: .voice, visitID: visitID, taskID: taskID)
            dismiss()
        } catch {
            recorder.error = error.localizedDescription
        }
    }
}
