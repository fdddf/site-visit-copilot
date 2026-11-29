import Foundation

// MARK: - From the server

nonisolated struct Visit: Codable, Identifiable, Equatable, Sendable {
    enum Status: String, Codable, Sendable {
        case scheduled, in_progress, submitted, in_review, needs_field, approved
        var acceptsCaptures: Bool { self == .scheduled || self == .in_progress || self == .needs_field }
    }
    let id: String
    let customer: String
    let address: String
    let scheduledAt: Date
    var status: Status
    let shots: [Shot]
    let tasks: [FollowUp]
    let assets: [RemoteAsset]
    let check: Check
    /// Files that were deleted on the server. This phone must not keep or send them.
    var deleted: [String]? = nil
}

nonisolated struct SpokenSegment: Decodable, Equatable, Sendable {
    let timeSeconds: Double
    let speaker: String
    let text: String
    let role: String?

    /// "Consultant (Speaker 1)" once the visit has been checked, "Speaker 1" before that.
    var name: String {
        guard let role, role != "other", role != "document" else { return speaker }
        return "\(role.replacing("_", with: " ").capitalized) (\(speaker))"
    }
}

/// A photo the checklist asks for.
nonisolated struct Shot: Codable, Identifiable, Hashable, Sendable {
    let id: String
    let section: String
    let title: String
    let help: String
    let required: Bool
    /// The last full check found a suitable photo, even if it was taken for something else.
    let covered: Bool
    /// Changes with the spoken instructions, so saved audio is used until then. Nil if the server can't speak.
    var speech: String? = nil
}

/// Something the office sent back.
nonisolated struct FollowUp: Codable, Identifiable, Hashable, Sendable {
    enum Kind: String, Codable, Sendable { case photo, question }
    let id: String
    let kind: Kind
    let slot: String?
    let title: String
    let instructions: String
}

nonisolated struct RemoteAsset: Codable, Identifiable, Equatable, Sendable {
    nonisolated struct PhotoCheck: Codable, Equatable, Sendable {
        enum Verdict: String, Codable, Sendable { case ok, retake, wrong_subject }
        let verdict: Verdict
        let message: String
    }
    let id: String
    let kind: Capture.Kind
    let slot: String?
    let taskId: String?
    let capturedAt: Date
    let check: PhotoCheck?
    let transcript: String?
    /// Whether a recording or document has been turned into text.
    var read: Bool? = nil
    var speakers: Int? = nil
    /// Captured by this worker, who may also delete it.
    var mine: Bool? = nil

    /// Still being checked or read, so the results don't include it yet.
    var isPending: Bool {
        switch kind {
        case .photo: check == nil
        case .voice: transcript == nil
        case .conversation, .document: read == false
        case .other: false
        }
    }
}

nonisolated struct Check: Codable, Equatable, Sendable {
    nonisolated struct Step: Codable, Identifiable, Hashable, Sendable {
        enum Kind: String, Codable, Sendable { case photo, question }
        let kind: Kind
        let id: String
        let title: String
        let detail: String
        let retake: Bool
    }
    let running: Bool
    let progress: String
    /// The result includes the newest photos and recordings.
    let current: Bool
    let failed: Bool
    let steps: [Step]
}

// MARK: - On this phone

/// One photo or recording. It is saved here first and only then uploaded, with an id that never changes.
nonisolated struct Capture: Codable, Identifiable, Equatable, Sendable {
    enum Kind: String, Codable, Sendable {
        case photo, voice, conversation, document, other
        /// A newer server may know more kinds. One unknown file mustn't hide the whole list.
        init(from decoder: any Decoder) throws {
            self = Kind(rawValue: try decoder.singleValueContainer().decode(String.self)) ?? .other
        }
        var mimeType: String {
            switch self {
            case .photo, .document, .other: "image/jpeg"
            case .voice: "audio/wav"
            case .conversation: "audio/mp4"
            }
        }
        var fileExtension: String {
            switch self {
            case .photo, .document, .other: ".jpg"
            case .voice: ".wav"
            case .conversation: ".m4a"
            }
        }
    }
    enum State: Codable, Equatable, Sendable {
        case waiting
        case uploaded
        /// The server refused it. Sending it again wouldn't help, so the worker decides.
        case rejected(String)
    }
    let id: String
    let visitID: String
    let kind: Kind
    let shotID: String?
    let taskID: String?
    let capturedAt: Date
    let sha256: String
    /// When the worker confirmed that everyone agreed to being recorded.
    var consentAt: Date? = nil
    var state: State = .waiting

    var fileName: String { id + kind.fileExtension }
}

// MARK: - Derived state

nonisolated enum ShotState: Equatable, Sendable {
    case missing, uploading, checking, done
    case retake(String)

    /// One good photo is enough, whatever happened before it. Otherwise the newest attempt counts.
    static func of(_ shot: Shot, assets: [RemoteAsset], captures: [Capture]) -> ShotState {
        let remote = assets.filter { $0.slot == shot.id }
        if shot.covered || remote.contains(where: { $0.check?.verdict == .ok }) { return .done }
        let remoteIDs = Set(remote.map(\.id))
        let local = captures.filter { $0.shotID == shot.id && !remoteIDs.contains($0.id) }
        if local.contains(where: { $0.state == .waiting }) { return .uploading }
        if local.contains(where: { $0.state == .uploaded }) || remote.contains(where: { $0.check == nil }) { return .checking }
        for capture in local { if case .rejected(let message) = capture.state { return .retake(message) } }
        if let check = remote.max(by: { $0.capturedAt < $1.capturedAt })?.check { return .retake(check.message) }
        return .missing
    }
}

nonisolated struct VisitProgress: Equatable, Sendable {
    let done: Int
    let total: Int
    init(visit: Visit, captures: [Capture]) {
        let required = visit.shots.filter(\.required)
        total = required.count
        done = required.count { ShotState.of($0, assets: visit.assets, captures: captures) == .done }
    }
    var fraction: Double { total == 0 ? 1 : Double(done) / Double(total) }
}

/// `sitevisit://pair?server=https://…&code=ABCD-EFGH`, from the QR code in the office app.
nonisolated struct PairingLink: Identifiable, Equatable, Sendable {
    let server: URL
    let code: String
    var id: String { server.absoluteString + code }

    /// Letters and digits in a complete code, as issued by the server.
    static let completeCodeLength = 12

    /// The QR code deliberately omits the last group, because other apps can claim the `sitevisit` scheme and read
    /// the link. The person types that group in from the office screen, so a complete code never travels in the link.
    var entryCode: String {
        Self.normalized(code).count < Self.completeCodeLength && !code.hasSuffix("-") ? code + "-" : code
    }

    static func normalized(_ code: String) -> String {
        code.uppercased().filter { $0.isASCII && ($0.isLetter || $0.isNumber) }
    }

    init?(_ url: URL) {
        guard url.scheme == "sitevisit", url.host() == "pair",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems,
              let server = items.first(where: { $0.name == "server" })?.value,
              let code = items.first(where: { $0.name == "code" })?.value, !code.isEmpty,
              let serverURL = Self.serverURL(server) else { return nil }
        self.server = serverURL
        self.code = code
    }

    /// Customer data only travels encrypted. Plain HTTP is for the simulator talking to this Mac.
    static func serverURL(_ text: String) -> URL? {
        let trimmed = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard let parts = URLComponents(string: trimmed.contains("://") ? trimmed : "https://" + trimmed),
              let host = parts.host, !host.isEmpty, parts.user == nil, parts.password == nil else { return nil }
        var isAllowed = parts.scheme == "https"
        #if targetEnvironment(simulator)
        isAllowed = isAllowed || (parts.scheme == "http" && host == "localhost")
        #endif
        guard isAllowed else { return nil }
        var origin = URLComponents()
        origin.scheme = parts.scheme
        origin.host = host
        origin.port = parts.port
        return origin.url
    }
}
