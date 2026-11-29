import AVFoundation
import Observation
import OSLog
import UIKit

/// Reads photo instructions and problems aloud, so the worker can look at the house instead of the screen.
/// The voice comes from Gradium through our server. Instructions are saved beforehand, so they also work offline.
@Observable
final class VoiceGuide {
    private static let setting = "spokenInstructions"
    var isOn: Bool = UserDefaults.standard.object(forKey: setting) == nil || UserDefaults.standard.bool(forKey: setting) {
        didSet {
            UserDefaults.standard.set(isOn, forKey: Self.setting)
            if !isOn { stop() }
        }
    }
    /// While a conversation is recorded, our voice would end up in it as another speaker.
    var isMuted = false {
        didSet { if isMuted { stop() } }
    }
    @ObservationIgnored private var player: AVAudioPlayer?
    @ObservationIgnored private var current: Task<Void, Never>?
    @ObservationIgnored private let folder: URL
    private var canSpeak: Bool { isOn && !isMuted && !UIAccessibility.isVoiceOverRunning }

    init(folder: URL = .cachesDirectory.appending(path: "Speech")) {
        self.folder = folder
        try? FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
    }

    /// The key comes from the server. It's only used as a file name if it looks like one.
    func cacheFile(_ key: String) -> URL? {
        key.isEmpty || key.contains { !$0.isLetter && !$0.isNumber } ? nil : folder.appending(path: key + ".wav")
    }
    private func instructions(for shot: Shot, visitID: String, store: FieldStore) async -> Data? {
        guard let key = shot.speech, let file = cacheFile(key) else { return nil }
        if let saved = try? Data(contentsOf: file) { return saved }
        guard let data = await store.spokenInstructions(visitID: visitID, shotID: shot.id) else { return nil }
        try? data.write(to: file, options: .atomic)
        return data
    }

    /// Called when a visit opens, ideally before leaving for the house. Required photos first.
    func prepare(_ visit: Visit, store: FieldStore) async {
        guard isOn else { return }
        for shot in visit.shots.filter(\.required) + visit.shots.filter({ !$0.required }) where !Task.isCancelled {
            _ = await instructions(for: shot, visitID: visit.id, store: store)
        }
    }

    /// Replaces whatever is being said: only the newest instruction is useful.
    func speak(_ shot: Shot, visitID: String, store: FieldStore) {
        stop()
        guard canSpeak else { return }
        current = Task {
            guard let data = await instructions(for: shot, visitID: visitID, store: store), !Task.isCancelled else { return }
            await playToEnd(data)
        }
    }
    /// Waits until the current instruction has been said.
    func speakCheck(of assetID: String, visitID: String, store: FieldStore) {
        guard canSpeak else { return }
        let before = current
        current = Task {
            await withTaskCancellationHandler { await before?.value } onCancel: { before?.cancel() }
            guard !Task.isCancelled, let data = await store.spokenCheck(visitID: visitID, assetID: assetID), !Task.isCancelled else { return }
            await playToEnd(data)
        }
    }
    /// For something the worker asked to hear, so it also plays when the automatic instructions are off.
    func play(_ data: Data) {
        stop()
        guard !isMuted else { return }
        current = Task { await playToEnd(data) }
    }
    func stop() {
        current?.cancel()
        current = nil
        guard player != nil else { return }
        player?.stop()
        endPlayback()
    }

    private func playToEnd(_ data: Data) async {
        // Checked again: a recording may have started while the audio was loading.
        guard !isMuted, let player = try? startPlayback(data) else { return }
        self.player = player
        while player.isPlaying, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(100)) }
        // Something newer may already be playing.
        if self.player === player { endPlayback() }
    }
    func startPlayback(_ data: Data) throws -> AVAudioPlayer {
        do {
            let session = AVAudioSession.sharedInstance()
            // Lowers music instead of stopping it, and is also heard when the phone is on silent.
            try session.setCategory(.playback, mode: .default, options: .duckOthers)
            try session.setActive(true)
            let player = try AVAudioPlayer(data: data)
            if DemoMedia.isActive { player.volume = 0 } // the Mac stays quiet
            guard player.play() else { throw CocoaError(.fileReadCorruptFile) }
            return player
        } catch {
            Logger(subsystem: "com.mzjpg.sitevisit", category: "guide").error("Speaking failed: \(error)")
            throw error
        }
    }
    private func endPlayback() {
        player = nil
        // Not while recording: that would stop the recording.
        if !isMuted { try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation) }
    }
}
