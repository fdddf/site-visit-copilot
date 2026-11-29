@preconcurrency import AVFoundation
import Foundation
import Testing
@testable import SiteVisit

@MainActor
struct LiveTests {
    @Test func wordsBecomeLines() {
        var text = LiveText()
        for word in ["Guten", "Tag.", " ", "Die", "Heizung"] { text.append(word) }
        #expect(text.lines.map(\.text) == ["Guten Tag.", "Die Heizung"])
        for number in 0..<400 { text.append("Line \(number).") }
        #expect(text.lines.count == 300)
        #expect(Set(text.lines.map(\.id)).count == 300)
    }

    @Test func messagesMatchTheService() throws {
        func object(_ text: String) throws -> NSDictionary { try #require(JSONSerialization.jsonObject(with: Data(text.utf8)) as? NSDictionary) }
        #expect(try object(LiveProtocol.setup(translatingTo: nil)) == ["type": "setup", "model_name": "default", "input_format": "pcm", "json_config": ["language": "any"]])
        #expect(try object(LiveProtocol.setup(translatingTo: "en"))
            == ["type": "setup", "model_name": "stt-translate", "input_format": "pcm", "json_config": ["language": "any", "target_language": "en"]])
        #expect(try object(LiveProtocol.audio(Data([1, 2, 3]))) == ["type": "audio", "audio": "AQID"])
        #expect(try object(LiveProtocol.flush(2)) == ["type": "flush", "flush_id": 2])
        let step = #"{"type":"step","vad":[{"horizon_s":0.5,"inactivity_prob":0.1},{"horizon_s":2,"inactivity_prob":0.75}]}"#
        #expect(try LiveProtocol.decode(.string(step)).quietness == 0.75)
        #expect(try LiveProtocol.decode(.string(#"{"type":"step","vad":[]}"#)).quietness == nil)
        #expect(try LiveProtocol.decode(.string(#"{"type":"text","text":"Hi","start_s":0.4}"#)).text == "Hi")
    }

    @Test func microphoneAudioIsConvertedAndCutIntoChunks() async throws {
        let input = try #require(AVAudioFormat(standardFormatWithSampleRate: 48_000, channels: 1))
        let output = try #require(MicrophoneTap.outputFormat)
        let converter = try #require(AVAudioConverter(from: input, to: output))
        var total = 0
        for _ in 0..<10 {
            let buffer = try #require(AVAudioPCMBuffer(pcmFormat: input, frameCapacity: 4800))
            buffer.frameLength = 4800
            total += MicrophoneTap.convert(buffer, with: converter, to: output)?.count ?? 0
        }
        // One second becomes 48,000 bytes. The converter may keep a few samples for the next buffer.
        #expect((46_000...48_000).contains(total))

        let tap = MicrophoneTap()
        var inputs = tap.inputs().makeAsyncIterator()
        tap.append(Data(repeating: 1, count: 3000))
        tap.append(Data(repeating: 2, count: 1000))
        tap.markPause()
        guard case .audio(let first)? = await inputs.next() else { return #expect(Bool(false), "audio comes first") }
        #expect(first.count == MicrophoneTap.chunkBytes && first.last == 2)
        #expect(await inputs.next() == .pause)
    }

    @Test func everyStretchOfSpeechEndsOnce() {
        var pacer = TranslationPacer()
        let ends = [0.9, 0.1, 0.0, 0.6, 0.7, 0.9, 1.0, 0.2, 0.9].enumerated().map { pacer.heard(quietness: $1, at: Double($0)) }
        #expect(ends == [false, false, false, false, false, true, false, false, true])
        var text = LiveText()
        text.append("Und der Zählerschrank, der ist")
        text.endLine()
        text.append("Die Heizung")
        text.append("steht im Keller.")
        #expect(text.lines.map(\.text) == ["Und der Zählerschrank, der ist", "Die Heizung steht im Keller."])
    }

    @Test func aStuckTranslationIsHelpedAndThenReconnected() {
        var pacer = TranslationPacer()
        _ = pacer.heard(quietness: 0, at: 0)
        let first = [0, 5, 9.9, 10, 15, 20, 21].map { pacer.wordArrived(at: $0) }
        // It is helped once, then reconnected, and the new connection gets its own time.
        #expect(first == [nil, nil, nil, .endSentence, nil, .reconnect, nil])
        let isShown = pacer.translationArrived(at: 22)
        let next = pacer.wordArrived(at: 40)
        #expect(isShown && next == nil)
    }

    @Test func translationsOfSilenceAreIgnored() {
        var pacer = TranslationPacer()
        _ = pacer.heard(quietness: 0, at: 0)
        _ = pacer.heard(quietness: 0.95, at: 5)
        let lastSentence = pacer.translationArrived(at: 7) // still on its way
        let madeUp = pacer.translationArrived(at: 13) // "Thank you."
        _ = pacer.heard(quietness: 0, at: 20)
        let nextSentence = pacer.translationArrived(at: 22)
        #expect(lastSentence && !madeUp && nextSentence)
    }

    /// Needs a running server and a German recording (24 kHz, 16-bit mono). It replaces the microphone.
    @Test(.enabled(if: ProcessInfo.processInfo.environment["LIVE_CODE"] != nil), .timeLimit(.minutes(1)))
    func speechIsShownAndTranslatedLive() async throws {
        let environment = ProcessInfo.processInfo.environment
        let server = try #require(environment["LIVE_SERVER"].flatMap(URL.init))
        let code = try #require(environment["LIVE_CODE"])
        let audio = try Data(contentsOf: URL(filePath: #require(environment["LIVE_AUDIO"])))
        let link = try #require(URL(string: "sitevisit://pair?server=\(server.absoluteString)&code=\(code)").flatMap(PairingLink.init))
        let connection = try await API.pair(link, deviceName: "Live test")
        let store = FieldStore(files: try LocalFiles(root: URL.temporaryDirectory.appending(path: UUID().uuidString)), connection: connection)
        let tap = MicrophoneTap()
        let live = LiveTranscriber()
        live.target = "en"
        live.listen(to: tap, store: store)
        for _ in 0..<100 where live.status != .live { try await Task.sleep(for: .milliseconds(100)) }
        try #require(live.status == .live)
        try await Task.sleep(for: .seconds(1)) // the translation connects on its own
        for start in stride(from: 0, to: audio.count, by: MicrophoneTap.chunkBytes) {
            tap.append(audio[start..<min(start + MicrophoneTap.chunkBytes, audio.count)])
            try await Task.sleep(for: .milliseconds(78))
        }
        for _ in 0..<40 { // silence, as if the microphone stayed on
            tap.append(Data(count: MicrophoneTap.chunkBytes))
            try await Task.sleep(for: .milliseconds(78))
        }
        let original = live.original.lines.map(\.text).joined(separator: " ")
        let translation = live.translation.lines.map(\.text).joined(separator: " ")
        print("LIVE ORIGINAL: \(original)")
        print("LIVE TRANSLATION: \(translation)")
        #expect(original.localizedCaseInsensitiveContains("Batteriespeicher"))
        #expect(translation.localizedCaseInsensitiveContains("battery"))
        // With the unfinished sentence in the recording, it must not be mixed with the next one.
        if environment["LIVE_UNFINISHED"] != nil {
            for line in live.original.lines { print("LIVE LINE O: \(line.text)") }
            for line in live.translation.lines { print("LIVE LINE T: \(line.text)") }
            #expect(!live.translation.lines.contains { $0.text.localizedCaseInsensitiveContains("meter") && $0.text.localizedCaseInsensitiveContains("heating") })
            #expect(translation.localizedCaseInsensitiveContains("heating"))
            #expect(live.original.lines.map(\.text).contains { $0.contains("Batteriespeicher") && $0.contains("möchten") })
            #expect(!translation.localizedCaseInsensitiveContains("thank you"))
        }
        live.stop()
        #expect(live.status == .off)
        try await Task.sleep(for: .seconds(2))
        #expect(live.status == .off) // a closed connection doesn't come back
    }
}
