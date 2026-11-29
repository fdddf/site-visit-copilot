import AVFoundation
import Testing
@testable import SiteVisit

/// Needs a real microphone and permission, so it only runs on a device where the app may already record.
@MainActor
struct RecorderTests {
    nonisolated static var canRecord: Bool {
        #if targetEnvironment(simulator)
        false
        #else
        AVAudioApplication.shared.recordPermission == .granted
        #endif
    }

    @Test(.enabled(if: canRecord)) func recordsSpeechServiceFormat() async throws {
        let recorder = Recorder()
        let run = Task { await recorder.start() }
        try await Task.sleep(for: .seconds(1.5))
        #expect(recorder.error == nil)
        try #require(recorder.phase == .recording)
        recorder.stop()
        await run.value
        let data = try recorder.data()
        recorder.discard()
        #expect(data.prefix(4) == Data("RIFF".utf8) && data.dropFirst(8).prefix(4) == Data("WAVE".utf8))
        #expect(data.count > 24_000) // at least half a second of 24 kHz, 16-bit mono
    }
}
