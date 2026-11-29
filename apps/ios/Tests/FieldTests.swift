import Foundation
import Testing
import UIKit
@testable import SiteVisit

@MainActor
struct FieldTests {
    private let shot = Shot(id: "s", section: "Roof", title: "Tile", help: "", required: true, covered: false)

    private func remote(_ id: String, _ verdict: RemoteAsset.PhotoCheck.Verdict?, at seconds: Double = 0) -> RemoteAsset {
        RemoteAsset(id: id, kind: .photo, slot: "s", taskId: nil, capturedAt: Date(timeIntervalSince1970: seconds),
                    check: verdict.map { .init(verdict: $0, message: "why \(id)") }, transcript: nil)
    }
    private func local(_ id: String, _ state: Capture.State) -> Capture {
        Capture(id: id, visitID: "v", kind: .photo, shotID: "s", taskID: nil, capturedAt: .now, sha256: "", state: state)
    }
    private func folder() -> URL { URL.temporaryDirectory.appending(path: UUID().uuidString) }

    @Test func shotStates() {
        #expect(ShotState.of(shot, assets: [], captures: []) == .missing)
        #expect(ShotState.of(shot, assets: [], captures: [local("a", .waiting)]) == .uploading)
        #expect(ShotState.of(shot, assets: [remote("a", nil)], captures: [local("a", .uploaded)]) == .checking)
        #expect(ShotState.of(shot, assets: [remote("a", .retake)], captures: []) == .retake("why a"))
        #expect(ShotState.of(shot, assets: [remote("a", .retake, at: 1), remote("b", .wrong_subject, at: 2)], captures: []) == .retake("why b"))
        #expect(ShotState.of(shot, assets: [remote("a", .ok, at: 1), remote("b", .retake, at: 2)], captures: []) == .done)
        #expect(ShotState.of(shot, assets: [], captures: [local("a", .rejected("no"))]) == .retake("no"))
    }

    @Test func pairingLinksNeedHTTPSAndAreReducedToTheOrigin() throws {
        func link(_ server: String) -> PairingLink? { URL(string: "sitevisit://pair?server=\(server)&code=ABCD-EFGH").flatMap(PairingLink.init) }
        #expect(link("https://office.example/some/path")?.server.absoluteString == "https://office.example")
        #expect(link("https://office.example@evil.example") == nil)
        #expect(link("http://office.example") == nil)
        #expect(link("https://office.example")?.code == "ABCD-EFGH")
        #expect(try PairingLink(#require(URL(string: "https://pair?server=https://a.example&code=X"))) == nil)
    }

    @Test func capturesSurviveARestart() throws {
        let files = try LocalFiles(root: folder())
        let store = FieldStore(files: files, connection: nil)
        try store.add(Data("photo".utf8), kind: .photo, visitID: "v", shotID: "s")
        let capture = try #require(store.captures.first)
        let restarted = FieldStore(files: files, connection: nil)
        #expect(restarted.captures == [capture])
        #expect(try Data(contentsOf: restarted.fileURL(capture)) == Data("photo".utf8))
        #expect(capture.sha256.count == 64)
        #expect(capture.id == capture.id.lowercased())
    }

    @Test func unreadableDataIsNeverOverwritten() throws {
        let files = try LocalFiles(root: folder())
        let state = files.root.appending(path: "state.json")
        try Data("broken".utf8).write(to: state)
        let store = FieldStore(files: files, connection: nil)
        #expect(store.storageProblem != nil)
        #expect(throws: (any Error).self) { try store.add(Data([1]), kind: .photo, visitID: "v") }
        store.cancelFinish("v")
        #expect(try Data(contentsOf: state) == Data("broken".utf8))
    }

    @Test func finishingOfflineIsRemembered() async throws {
        let files = try LocalFiles(root: folder())
        await FieldStore(files: files, connection: nil).finish("v")
        #expect(FieldStore(files: files, connection: nil).finishing == ["v"])
    }

    @Test func uploadOutcomes() {
        func name(_ status: Int?) -> String {
            switch Uploader.outcome(status: status, body: Data(#"{"error":"Damaged"}"#.utf8)) {
            case .stored: "stored"
            case .rejected(let reason): reason
            case .signedOut: "signedOut"
            case .interrupted: "interrupted"
            }
        }
        #expect([200, 201].map(name) == ["stored", "stored"])
        #expect(name(400) == "Damaged")
        #expect(name(401) == "signedOut")
        #expect([nil, 429, 500, 503].map(name) == Array(repeating: "interrupted", count: 4))
    }

    @Test func uploadRequestCarriesTheEvidence() throws {
        let api = API(connection: Connection(server: try #require(URL(string: "https://office.example")), token: "t", name: ""))
        let request = try api.uploadRequest(for: local("abc", .waiting))
        let url = try #require(request.url)
        #expect(url.path() == "/api/field/visits/v/assets/abc")
        let query = Dictionary(uniqueKeysWithValues: (URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems ?? []).map { ($0.name, $0.value) })
        #expect(query["slot"] == "s")
        #expect(ServerDate.parse((query["capturedAt"] ?? "") ?? "") != nil)
        #expect(request.value(forHTTPHeaderField: "Authorization") == "Bearer t")
    }

    @Test func photoProblemsAreFoundOffline() throws {
        func issue(_ draw: (CGContext) -> Void) throws -> PhotoIssue? {
            let format = UIGraphicsImageRendererFormat()
            format.scale = 1
            let image = UIGraphicsImageRenderer(size: CGSize(width: 800, height: 600), format: format).image { draw($0.cgContext) }
            return PhotoTools.issue(in: try #require(image.cgImage))
        }
        func fill(_ context: CGContext, _ white: CGFloat) {
            context.setFillColor(UIColor(white: white, alpha: 1).cgColor)
            context.fill(CGRect(x: 0, y: 0, width: 800, height: 600))
        }
        #expect(try issue { fill($0, 0.02) } == .tooDark)
        #expect(try issue { fill($0, 1) } == .tooBright)
        #expect(try issue { fill($0, 0.5) } == .blurry)
        // One sharp corner on a plain wall is enough.
        #expect(try issue { context in
            fill(context, 0.5)
            context.setFillColor(UIColor.black.cgColor)
            for x in stride(from: 0, to: 180, by: 12) { context.fill(CGRect(x: x, y: 0, width: 6, height: 140)) }
        } == nil)
    }

    @Test func olderCapturesAndNewKindsCanBeRead() throws {
        let old = #"{"id":"a","visitID":"v","kind":"voice","capturedAt":0,"sha256":"","state":{"waiting":{}}}"#
        #expect(try JSONDecoder().decode(Capture.self, from: Data(old.utf8)).consentAt == nil)
        let new = #"{"id":"a","kind":"hologram","slot":null,"taskId":null,"capturedAt":"2026-11-29T08:00:00.000Z","check":null}"#
        let asset = try API.decoder.decode(RemoteAsset.self, from: Data(new.utf8))
        #expect(asset.kind == .other && !asset.isPending)
        let reading = #"{"id":"a","kind":"document","slot":null,"taskId":null,"capturedAt":"2026-11-29T08:00:00.000Z","check":null,"read":false}"#
        #expect(try API.decoder.decode(RemoteAsset.self, from: Data(reading.utf8)).isPending)
    }

    @Test func conversationUploadsCarryTheAgreement() throws {
        let connection = Connection(server: try #require(URL(string: "https://office.example")), token: "t", name: "Tom")
        let capture = Capture(id: "a", visitID: "v", kind: .conversation, shotID: nil, taskID: nil, capturedAt: .now, sha256: "", consentAt: Date(timeIntervalSince1970: 0))
        let request = try API(connection: connection).uploadRequest(for: capture)
        let query = URLComponents(url: try #require(request.url), resolvingAgainstBaseURL: false)?.queryItems ?? []
        #expect(query.first { $0.name == "consentAt" }?.value == "1970-01-01T00:00:00.000Z")
        #expect(request.value(forHTTPHeaderField: "Content-Type") == "audio/mp4")
    }

    @Test func spokenInstructionFilesStayInTheirFolder() {
        let guide = VoiceGuide(folder: folder())
        #expect(guide.cacheFile("0a1b2c") != nil)
        #expect(guide.cacheFile("../state") == nil)
        #expect(guide.cacheFile("") == nil)
    }

    @Test func filesDeletedAtTheOfficeAreRemovedHereAndUnsentOnesCanBeUndone() async throws {
        let files = try LocalFiles(root: folder())
        let store = FieldStore(files: files, connection: nil)
        let wrong = try store.add(Data("a".utf8), kind: .photo, visitID: "v")
        let recording = try store.add(Data("b".utf8), kind: .conversation, visitID: "v", consentAt: .now)
        let wrongFile = try store.fileURL(#require(store.captures.first))
        let recordingFile = try store.fileURL(#require(store.captures.last))
        await store.delete(wrong, visitID: "v")
        #expect(store.captures.map(\.id) == [recording])
        #expect(!FileManager.default.fileExists(atPath: wrongFile.path))

        let check = Check(running: false, progress: "", current: true, failed: false, steps: [])
        store.apply([Visit(id: "v", customer: "", address: "", scheduledAt: .now, status: .in_progress, shots: [], tasks: [], assets: [], check: check, deleted: [recording])])
        #expect(store.captures.isEmpty)
        #expect(!FileManager.default.fileExists(atPath: recordingFile.path))
        #expect(try files.load().captures.isEmpty)
    }
}
