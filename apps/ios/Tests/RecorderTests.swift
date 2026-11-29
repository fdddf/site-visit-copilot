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

    /// The camera keeps running during a recording, and our own voice must never end up in it.
    @Test(.enabled(if: canRecord)) func conversationsAreSavedWithConsentAndSilenceTheGuide() async throws {
        let root = URL.temporaryDirectory.appending(path: UUID().uuidString)
        defer { try? FileManager.default.removeItem(at: root) }
        let store = FieldStore(files: try LocalFiles(root: root), connection: nil)
        let guide = VoiceGuide(folder: root)
        let conversation = ConversationRecorder()
        let consentAt = Date.now
        #expect(await conversation.start(visitID: "v", consentAt: consentAt, store: store, guide: guide) == nil)
        try #require(conversation.isRecording)
        #expect(guide.isMuted)
        guide.play(Data()) // ignored, and doesn't stop the recording
        try await Task.sleep(for: .seconds(2))
        #expect(conversation.isRecording)
        conversation.stop()
        #expect(!guide.isMuted)
        let capture = try #require(store.captures.first)
        #expect(capture.kind == .conversation && capture.consentAt == consentAt && capture.fileName.hasSuffix(".m4a"))
        let data = try Data(contentsOf: store.fileURL(capture))
        #expect(data.dropFirst(4).prefix(4) == Data("ftyp".utf8))
        #expect(data.count > 2_000)

        // Playback has to work right after a recording has used the microphone.
        let player = try guide.startPlayback(silence)
        #expect(player.isPlaying)
        player.stop()
    }

    /// The live text listens at the same time as the recorder. Neither may disturb the other.
    @Test(.enabled(if: canRecord)) func liveTextAndRecordingShareTheMicrophone() async throws {
        let recorder = Recorder()
        let run = Task { await recorder.start() }
        try await Task.sleep(for: .seconds(1))
        try #require(recorder.phase == .recording)
        let tap = MicrophoneTap()
        let chunks = tap.chunks()
        try tap.start()
        let counting = Task {
            var count = 0
            for await _ in chunks { count += 1 }
            return count
        }
        try await Task.sleep(for: .seconds(2))
        #expect(recorder.phase == .recording && recorder.elapsed > 2)
        tap.stop()
        #expect(await counting.value > 10)
        recorder.stop()
        await run.value
        #expect(try recorder.data().count > 24_000 * 2 * 2) // the recording has no gap
        recorder.discard()
    }

    /// 0.5 seconds of 24 kHz, 16-bit mono WAV.
    private var silence: Data {
        func bytes(_ value: UInt32) -> Data { withUnsafeBytes(of: value.littleEndian) { Data($0) } }
        func bytes(_ value: UInt16) -> Data { withUnsafeBytes(of: value.littleEndian) { Data($0) } }
        let length: UInt32 = 24_000
        var data = Data("RIFF".utf8) + bytes(36 + length) + Data("WAVEfmt ".utf8) + bytes(UInt32(16))
        data += bytes(UInt16(1)) + bytes(UInt16(1)) + bytes(UInt32(24_000)) + bytes(UInt32(48_000)) + bytes(UInt16(2)) + bytes(UInt16(16))
        return data + Data("data".utf8) + bytes(length) + Data(count: Int(length))
    }
}
