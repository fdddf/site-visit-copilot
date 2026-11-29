import Foundation

/// The simulator has no camera, and its microphone would be the Mac's. For demo videos, the files given at launch replace
/// both. Everything after that is real: checks, uploads, live text and translation. Phones and release builds ignore it.
nonisolated enum DemoMedia {
    #if DEBUG && targetEnvironment(simulator)
    private static let environment = ProcessInfo.processInfo.environment
    /// "Title=first.jpg,second.jpg|*=other.jpg": the pictures for each kind of shot, in the order they are taken.
    static let photos: [String: [URL]] = Dictionary(
        (environment["DEMO_PHOTOS"] ?? "").split(separator: "|").compactMap { entry -> (String, [URL])? in
            let parts = entry.split(separator: "=", maxSplits: 1)
            return parts.count == 2 ? (String(parts[0]), parts[1].split(separator: ",").map { URL(filePath: String($0)) }) : nil
        }, uniquingKeysWith: { first, _ in first })
    /// 24 kHz, 16-bit mono, for the live text.
    static let speech: URL? = environment["DEMO_SPEECH"].map { URL(filePath: $0) }
    /// The same speech as M4A, saved as the recording.
    static let recording: URL? = environment["DEMO_RECORDING"].map { URL(filePath: $0) }
    #else
    static let photos: [String: [URL]] = [:]
    static let speech: URL? = nil
    static let recording: URL? = nil
    #endif
    static var isActive: Bool { !photos.isEmpty || speech != nil }

    /// Plays the file into the live text at normal speed, followed by silence, as if a microphone stayed on.
    static func play(_ file: URL, into tap: MicrophoneTap) async {
        guard let audio = try? Data(contentsOf: file) else { return }
        let start = ContinuousClock.now
        var sent = 0
        while !Task.isCancelled {
            let position = sent * MicrophoneTap.chunkBytes
            let end = min(position + MicrophoneTap.chunkBytes, audio.count)
            tap.append(position < audio.count ? Data(audio[position..<end]) : Data(count: MicrophoneTap.chunkBytes))
            sent += 1
            try? await Task.sleep(until: start + .milliseconds(80 * sent), clock: .continuous)
        }
    }
}
