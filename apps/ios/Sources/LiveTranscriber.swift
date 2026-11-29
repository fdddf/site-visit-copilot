@preconcurrency import AVFoundation
import Observation
import OSLog
import SwiftUI

/// A second, independent tap on the microphone, in the format the live speech service expects: 24 kHz, 16-bit mono.
/// The recording itself doesn't depend on it.
nonisolated final class MicrophoneTap: @unchecked Sendable {
    enum Input: Equatable, Sendable {
        case audio(Data)
        /// The sentence has ended here. It travels with the audio, so it can't overtake or fall behind it.
        case pause
    }
    /// 80 ms, as the service recommends.
    static let chunkBytes = 3840
    static let outputFormat = AVAudioFormat(commonFormat: .pcmFormatInt16, sampleRate: 24_000, channels: 1, interleaved: true)

    private let engine = AVAudioEngine()
    private let lock = NSLock()
    private var listeners: [UUID: AsyncStream<Input>.Continuation] = [:]
    private var pending = Data()
    private var observer: (any NSObjectProtocol)?

    /// Keeps at most the newest ten seconds if the connection is slow, so the text never falls far behind.
    func inputs() -> AsyncStream<Input> {
        let id = UUID()
        let (stream, continuation) = AsyncStream.makeStream(of: Input.self, bufferingPolicy: .bufferingNewest(125))
        continuation.onTermination = { [weak self] _ in self?.remove(id) }
        lock.withLock { listeners[id] = continuation }
        return stream
    }
    private func remove(_ id: UUID) { _ = lock.withLock { listeners.removeValue(forKey: id) } }

    func start() throws {
        try connect()
        // Headphones being connected, for example, changes the input format and stops the engine.
        observer = NotificationCenter.default.addObserver(forName: .AVAudioEngineConfigurationChange, object: engine, queue: .main) { [weak self] _ in
            try? self?.connect()
        }
    }
    private func connect() throws {
        let input = engine.inputNode
        input.removeTap(onBus: 0)
        let format = input.outputFormat(forBus: 0)
        guard format.sampleRate > 0, format.channelCount > 0, let output = Self.outputFormat,
              let converter = AVAudioConverter(from: format, to: output) else { throw CocoaError(.featureUnsupported) }
        input.installTap(onBus: 0, bufferSize: 4096, format: format) { [weak self] buffer, _ in
            if let data = Self.convert(buffer, with: converter, to: output) { self?.append(data) }
        }
        engine.prepare()
        try engine.start()
    }
    func stop() {
        if let observer { NotificationCenter.default.removeObserver(observer) }
        observer = nil
        engine.inputNode.removeTap(onBus: 0)
        engine.stop()
        let ended = lock.withLock {
            defer { listeners = [:]; pending = Data() }
            return Array(listeners.values)
        }
        ended.forEach { $0.finish() }
    }

    static func convert(_ buffer: AVAudioPCMBuffer, with converter: AVAudioConverter, to format: AVAudioFormat) -> Data? {
        let capacity = AVAudioFrameCount(Double(buffer.frameLength) * format.sampleRate / buffer.format.sampleRate) + 64
        guard let output = AVAudioPCMBuffer(pcmFormat: format, frameCapacity: capacity) else { return nil }
        nonisolated(unsafe) var isUsed = false
        nonisolated(unsafe) let input = buffer
        var error: NSError?
        converter.convert(to: output, error: &error) { _, status in
            // "No data now" instead of "end of stream": the converter continues with the next buffer.
            status.pointee = isUsed ? .noDataNow : .haveData
            defer { isUsed = true }
            return isUsed ? nil : input
        }
        guard error == nil, output.frameLength > 0, let samples = output.int16ChannelData else { return nil }
        return Data(bytes: samples[0], count: Int(output.frameLength) * MemoryLayout<Int16>.size)
    }
    func append(_ data: Data) {
        lock.withLock {
            pending.append(data)
            while pending.count >= Self.chunkBytes {
                let chunk = Data(pending.prefix(Self.chunkBytes))
                pending.removeFirst(Self.chunkBytes)
                for listener in listeners.values { listener.yield(.audio(chunk)) }
            }
        }
    }
    func markPause() {
        lock.withLock { for listener in listeners.values { listener.yield(.pause) } }
    }
}

/// The messages of the live speech service (docs.gradium.ai).
nonisolated enum LiveProtocol {
    struct Message: Decodable, Sendable {
        struct Activity: Decodable, Sendable {
            let horizon_s: Double
            let inactivity_prob: Double
        }
        let type: String
        let text: String?
        let vad: [Activity]?

        /// How likely it is that nobody speaks for the next two seconds. Only the original stream reports this.
        var quietness: Double? { vad?.first { $0.horizon_s == 2 }?.inactivity_prob }
    }
    private struct Flush: Encodable {
        let type = "flush"
        let flush_id: Int
    }
    static func flush(_ id: Int) throws -> String { try text(Flush(flush_id: id)) }
    private struct Setup: Encodable {
        struct Config: Encodable {
            let language = "any" // recognised automatically
            let target_language: String?
        }
        let type = "setup"
        let model_name: String
        let input_format = "pcm"
        let json_config: Config
    }
    private struct Audio: Encodable {
        let type = "audio"
        let audio: Data // encoded as Base64
    }
    static func setup(translatingTo language: String?) throws -> String {
        try text(Setup(model_name: language == nil ? "default" : "stt-translate", json_config: .init(target_language: language)))
    }
    static func audio(_ chunk: Data) throws -> String { try text(Audio(audio: chunk)) }
    private static func text(_ value: some Encodable) throws -> String { String(decoding: try JSONEncoder().encode(value), as: UTF8.self) }
    static func decode(_ message: URLSessionWebSocketTask.Message) throws -> Message {
        switch message {
        case .string(let text): try JSONDecoder().decode(Message.self, from: Data(text.utf8))
        case .data(let data): try JSONDecoder().decode(Message.self, from: data)
        @unknown default: throw URLError(.cannotParseResponse)
        }
    }
}

/// Text that grows while people talk. Words arrive one by one, and translations sentence by sentence.
nonisolated struct LiveText: Equatable, Sendable {
    struct Line: Identifiable, Equatable, Sendable {
        let id: Int
        var text: String
    }
    private(set) var lines: [Line] = []
    private var nextID = 0
    private var startsNewLine = false

    /// People often stop without finishing a sentence.
    mutating func endLine() { startsNewLine = true }
    mutating func append(_ text: String) {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !text.isEmpty else { return }
        if !startsNewLine, let last = lines.indices.last, let end = lines[last].text.last, !".!?".contains(end) {
            lines[last].text += " " + text
        } else {
            startsNewLine = false
            lines.append(Line(id: nextID, text: text))
            nextID += 1
            if lines.count > 300 { lines.removeFirst() }
        }
    }
}

/// The translation waits for a complete sentence and doesn't notice pauses itself. Without help, half a sentence is
/// held back and mixed with the next one. This decides when to end a sentence, and notices when the translation is stuck.
nonisolated struct TranslationPacer: Equatable, Sendable {
    enum Action: Equatable, Sendable { case endSentence, reconnect }
    static let flushAfter: TimeInterval = 10
    static let reconnectAfter: TimeInterval = 20
    /// Translations still arrive for a moment after someone stops. Later ones are made up ("Thank you.").
    static let quietLimit: TimeInterval = 3

    private var isSpeaking = false
    private var quietSince: TimeInterval?
    /// When the first word was said that hasn't been translated yet.
    private var waitingSince: TimeInterval?
    private var hasFlushed = false

    /// True once at the end of every stretch of speech.
    mutating func heard(quietness: Double, at time: TimeInterval) -> Bool {
        if quietness < 0.5 {
            isSpeaking = true
            quietSince = nil
        } else if isSpeaking, quietness > 0.8 {
            isSpeaking = false
            quietSince = time
            return true
        }
        return false
    }
    mutating func wordArrived(at time: TimeInterval) -> Action? {
        let start = waitingSince ?? time
        waitingSince = start
        if time - start >= Self.reconnectAfter {
            restart()
            return .reconnect
        }
        if time - start >= Self.flushAfter, !hasFlushed {
            hasFlushed = true
            return .endSentence
        }
        return nil
    }
    /// False if nobody has spoken for a while, so this can't be a translation of anything.
    mutating func translationArrived(at time: TimeInterval) -> Bool {
        if let quietSince, time - quietSince > Self.quietLimit { return false }
        restart()
        return true
    }
    /// Also when a new connection starts.
    mutating func restart() {
        waitingSince = nil
        hasFlushed = false
    }
}

/// Shows what is being said, and its translation, while recording. It's only a preview: it isn't saved or used as
/// evidence. The final text is made from the recording itself.
@Observable
final class LiveTranscriber {
    enum Status: Equatable { case off, connecting, live, unavailable }
    /// The languages the service can translate into.
    static let languages = ["en", "de", "fr", "es", "pt"]
    private static let setting = "translationLanguage"

    private(set) var status = Status.off
    fileprivate(set) var original = LiveText()
    fileprivate(set) var translation = LiveText()
    /// Nil: no translation.
    var target: String? = UserDefaults.standard.string(forKey: setting) ?? "en" {
        didSet {
            guard target != oldValue else { return }
            UserDefaults.standard.set(target ?? "", forKey: Self.setting)
            translation = LiveText()
            if tap != nil { startTranslation() }
        }
    }
    @ObservationIgnored private var tap: MicrophoneTap?
    @ObservationIgnored private var store: FieldStore?
    @ObservationIgnored fileprivate var pacer = TranslationPacer()
    @ObservationIgnored fileprivate var lineEnd: TimeInterval?
    @ObservationIgnored private var demoSpeech: Task<Void, Never>?
    @ObservationIgnored private var originalTask: Task<Void, Never>?
    @ObservationIgnored private var translationTask: Task<Void, Never>?

    init() {
        if target == "" { target = nil }
    }

    /// Call after the audio session is active. Problems here never affect the recording.
    func start(store: FieldStore) {
        stop()
        original = LiveText()
        translation = LiveText()
        let tap = MicrophoneTap()
        if let speech = DemoMedia.speech {
            listen(to: tap, store: store)
            demoSpeech = Task {
                while status == .connecting, !Task.isCancelled { try? await Task.sleep(for: .milliseconds(100)) }
                await DemoMedia.play(speech, into: tap)
            }
            return
        }
        do {
            try tap.start()
        } catch {
            Logger(subsystem: "com.mzjpg.sitevisit", category: "live").error("The microphone tap failed: \(error)")
            tap.stop()
            status = .unavailable
            return
        }
        listen(to: tap, store: store)
    }
    func listen(to tap: MicrophoneTap, store: FieldStore) {
        self.tap = tap
        self.store = store
        pacer = TranslationPacer()
        lineEnd = nil
        status = .connecting
        originalTask = Task { await run(tap, store: store, language: nil) }
        startTranslation()
    }
    /// Has to happen before the audio session is turned off.
    func stop() {
        demoSpeech?.cancel()
        demoSpeech = nil
        originalTask?.cancel()
        translationTask?.cancel()
        originalTask = nil
        translationTask = nil
        tap?.stop()
        tap = nil
        store = nil
        status = .off
    }
    fileprivate func startTranslation() {
        let previous = translationTask
        previous?.cancel()
        translationTask = nil
        pacer.restart()
        guard let target, let tap, let store else { return }
        translationTask = Task {
            if let previous {
                // The service allows few connections at once, so the old one has to be gone first.
                await previous.value
                try? await Task.sleep(for: .seconds(1))
            }
            await run(tap, store: store, language: target)
        }
    }

    /// Keeps one connection open and replaces it when it drops. Every connection needs a new link.
    private func run(_ tap: MicrophoneTap, store: FieldStore, language: String?) async {
        var pause = 1.0
        while !Task.isCancelled {
            if let url = await store.liveURL(), !Task.isCancelled {
                let started = Date.now
                await connect(url, tap: tap, language: language)
                if started.timeIntervalSinceNow < -30 { pause = 1 }
            }
            guard !Task.isCancelled else { return }
            if language == nil { status = .unavailable }
            try? await Task.sleep(for: .seconds(pause))
            pause = min(pause * 2, 20)
        }
    }

    private func connect(_ url: URL, tap: MicrophoneTap, language: String?) async {
        let socket = URLSession.shared.webSocketTask(with: url)
        // receive() doesn't react to cancellation, so the socket is closed instead.
        await withTaskCancellationHandler {
            socket.resume()
            do {
                try await socket.send(.string(LiveProtocol.setup(translatingTo: language)))
                guard try LiveProtocol.decode(await socket.receive()).type == "ready" else { throw URLError(.badServerResponse) }
                if language == nil, !Task.isCancelled { status = .live }
                let inputs = tap.inputs()
                let sender = Task {
                    do {
                        var pauses = 0
                        for await input in inputs {
                            switch input {
                            case .audio(let chunk): try await socket.send(.string(LiveProtocol.audio(chunk)))
                            case .pause:
                                guard language != nil else { continue } // the original shows every word anyway
                                pauses += 1
                                try await socket.send(.string(LiveProtocol.flush(pauses)))
                            }
                        }
                    } catch {}
                    socket.cancel(with: .goingAway, reason: nil) // also ends receive() below
                }
                defer { sender.cancel() }
                while !Task.isCancelled {
                    let message = try LiveProtocol.decode(await socket.receive())
                    guard !Task.isCancelled else { break }
                    if message.type == "error" || message.type == "end_of_stream" { break }
                    if language == nil { receiveOriginal(message, tap: tap) } else { receiveTranslation(message) }
                }
            } catch {
                // Never log the URL: it contains the one-time token.
                let error = error as NSError
                let code = "\(error.domain) \(error.code), close code \(socket.closeCode.rawValue)"
                if !Task.isCancelled { Logger(subsystem: "com.mzjpg.sitevisit", category: "live").notice("The live connection ended: \(code, privacy: .public)") }
            }
            socket.cancel(with: .goingAway, reason: nil)
        } onCancel: {
            socket.cancel(with: .goingAway, reason: nil)
        }
    }
}

extension LiveTranscriber {
    fileprivate var now: TimeInterval { ProcessInfo.processInfo.systemUptime }

    fileprivate func receiveOriginal(_ message: LiveProtocol.Message, tap: MicrophoneTap) {
        if let quietness = message.quietness, pacer.heard(quietness: quietness, at: now) {
            tap.markPause()
            // The last words arrive about a second after they were said, and still belong to this line.
            lineEnd = now + 1.2
        }
        if let end = lineEnd, now >= end {
            original.endLine()
            lineEnd = nil
        }
        guard message.type == "text", let text = message.text else { return }
        original.append(text)
        guard target != nil else { return }
        switch pacer.wordArrived(at: now) {
        case .endSentence: tap.markPause()
        case .reconnect: startTranslation()
        case nil: break
        }
    }
    fileprivate func receiveTranslation(_ message: LiveProtocol.Message) {
        guard message.type == "text", let text = message.text, pacer.translationArrived(at: now) else { return }
        translation.append(text)
    }
}

struct LiveTextView: View {
    @Bindable var live: LiveTranscriber

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            switch live.status {
            case .off: EmptyView()
            case .connecting: Label("Connecting the live text…", systemImage: "captions.bubble").foregroundStyle(.secondary)
            case .live: EmptyView()
            case .unavailable: Label("No live text right now. The recording continues and is turned into text later.", systemImage: "captions.bubble").foregroundStyle(.attention)
            }
            LiveColumn(title: "Live text", lines: live.original.lines, placeholder: "What is said appears here.")
            Divider()
            HStack {
                Text("Translation").font(.subheadline.weight(.semibold)).foregroundStyle(.secondary)
                Spacer()
                Picker("Translate into", selection: $live.target) {
                    Text("Off").tag(String?.none)
                    ForEach(LiveTranscriber.languages, id: \.self) { code in
                        Text(Locale.current.localizedString(forLanguageCode: code) ?? code).tag(String?.some(code))
                    }
                }
            }
            if live.target != nil {
                LiveColumn(title: nil, lines: live.translation.lines, placeholder: "Translations appear sentence by sentence.")
            }
        }
        .font(.body)
    }
}

/// Stays at the newest text, unless the reader scrolls back.
struct LiveColumn: View {
    let title: LocalizedStringKey?
    let lines: [LiveText.Line]
    let placeholder: LocalizedStringKey

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            if let title { Text(title).font(.subheadline.weight(.semibold)).foregroundStyle(.secondary) }
            ScrollView {
                LazyVStack(alignment: .leading, spacing: 8) {
                    if lines.isEmpty { Text(placeholder).foregroundStyle(.secondary) }
                    ForEach(lines) { Text($0.text).textSelection(.enabled) }
                }
                .frame(maxWidth: .infinity, alignment: .leading)
            }
            .defaultScrollAnchor(.bottom)
        }
        .frame(maxHeight: .infinity, alignment: .top)
    }
}

/// The conversation as it is being said. Closing it doesn't stop the recording.
struct LiveSheet: View {
    @Environment(ConversationRecorder.self) private var conversation
    @Environment(\.dismiss) private var dismiss

    var body: some View {
        NavigationStack {
            LiveTextView(live: conversation.live)
                .padding()
                .navigationTitle("Conversation")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Back to the visit") { dismiss() } } }
                .safeAreaInset(edge: .bottom) {
                    VStack(alignment: .leading, spacing: 8) {
                        RecordingBar(opensText: false)
                        Text("This preview isn't saved. The office gets the recording, and its text is made from that.").font(.footnote).foregroundStyle(.secondary)
                    }
                    .padding()
                    .background(.bar)
                }
                .onChange(of: conversation.isRecording) { _, isRecording in if !isRecording { dismiss() } }
        }
    }
}
