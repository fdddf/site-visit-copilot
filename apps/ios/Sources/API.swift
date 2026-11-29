import Foundation
import Security

nonisolated struct Connection: Codable, Equatable, Sendable {
    let server: URL
    let token: String
    let name: String
}

/// The device token. It stays in the Keychain of this phone and isn't part of backups.
nonisolated enum ConnectionVault {
    private static var query: [CFString: Any] {
        [kSecClass: kSecClassGenericPassword, kSecAttrService: "com.mzjpg.sitevisit", kSecAttrAccount: "connection"]
    }
    static func load() -> Connection? {
        var item: CFTypeRef?
        let search = query.merging([kSecReturnData: true, kSecMatchLimit: kSecMatchLimitOne]) { $1 }
        guard SecItemCopyMatching(search as CFDictionary, &item) == errSecSuccess, let data = item as? Data else { return nil }
        return try? JSONDecoder().decode(Connection.self, from: data)
    }
    static func save(_ connection: Connection) throws {
        SecItemDelete(query as CFDictionary)
        // Readable after the first unlock, so uploads also work while the phone is locked.
        let attributes = query.merging([
            kSecValueData: try JSONEncoder().encode(connection),
            kSecAttrAccessible: kSecAttrAccessibleAfterFirstUnlockThisDeviceOnly,
        ]) { $1 }
        guard SecItemAdd(attributes as CFDictionary, nil) == errSecSuccess else { throw APIError(status: 0, message: "The connection couldn't be saved on this phone.") }
    }
    static func clear() { SecItemDelete(query as CFDictionary) }
}

nonisolated struct APIError: LocalizedError, Sendable {
    let status: Int
    let message: String
    var openTasks: [String] = []
    var missingAssets: [String] = []
    var errorDescription: String? { message }
}

nonisolated enum ServerDate {
    static let style = Date.ISO8601FormatStyle(includingFractionalSeconds: true)
    static func parse(_ text: String) -> Date? { (try? style.parse(text)) ?? (try? Date.ISO8601FormatStyle().parse(text)) }
}

nonisolated struct API: Sendable {
    let connection: Connection

    private struct Failure: Decodable {
        let error: String?
        let openTasks: [String]?
        let missingAssets: [String]?
    }
    private struct VisitList: Decodable { let visits: [Visit] }

    static let decoder: JSONDecoder = {
        let decoder = JSONDecoder()
        decoder.dateDecodingStrategy = .custom { decoder in
            let container = try decoder.singleValueContainer()
            guard let date = ServerDate.parse(try container.decode(String.self)) else {
                throw DecodingError.dataCorruptedError(in: container, debugDescription: "Invalid date")
            }
            return date
        }
        return decoder
    }()

    static func failure(status: Int, body: Data) -> APIError {
        let failure = try? decoder.decode(Failure.self, from: body)
        return APIError(status: status, message: failure?.error ?? "The server answered with an error (\(status)).",
                        openTasks: failure?.openTasks ?? [], missingAssets: failure?.missingAssets ?? [])
    }

    private static func send(_ request: URLRequest) async throws -> Data {
        let (data, response) = try await URLSession.shared.data(for: request)
        let status = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200..<300).contains(status) else { throw failure(status: status, body: data) }
        return data
    }

    static func pair(_ link: PairingLink, deviceName: String) async throws -> Connection {
        struct Reply: Decodable { let token: String; let name: String }
        var request = URLRequest(url: link.server.appending(path: "api/field/pair"), timeoutInterval: 20)
        request.httpMethod = "POST"
        request.setValue("application/json", forHTTPHeaderField: "Content-Type")
        request.setValue("svc", forHTTPHeaderField: "X-Requested-With")
        request.httpBody = try JSONEncoder().encode(["code": link.code, "deviceName": deviceName])
        let reply = try decoder.decode(Reply.self, from: try await send(request))
        return Connection(server: link.server, token: reply.token, name: reply.name)
    }

    private func request(_ path: String, method: String = "GET", body: (any Encodable & Sendable)? = nil) throws -> URLRequest {
        var request = URLRequest(url: connection.server.appending(path: "api/field/" + path), timeoutInterval: 30)
        request.httpMethod = method
        request.setValue("Bearer " + connection.token, forHTTPHeaderField: "Authorization")
        if let body {
            request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            request.httpBody = try JSONEncoder().encode(body)
        }
        return request
    }

    func visits() async throws -> [Visit] {
        try Self.decoder.decode(VisitList.self, from: try await Self.send(request("visits"))).visits
    }
    func visit(_ id: String) async throws -> Visit {
        try Self.decoder.decode(Visit.self, from: try await Self.send(request("visits/\(id)")))
    }
    func startCheck(_ id: String) async throws -> Visit {
        try Self.decoder.decode(Visit.self, from: try await Self.send(request("visits/\(id)/check", method: "POST")))
    }
    func submit(_ id: String, assetIDs: [String]) async throws -> Visit {
        try Self.decoder.decode(Visit.self, from: try await Self.send(request("visits/\(id)/submit", method: "POST", body: ["assetIds": assetIDs])))
    }
    func skipTask(_ taskID: String, visitID: String, reason: String) async throws -> Visit {
        try Self.decoder.decode(Visit.self, from: try await Self.send(request("visits/\(visitID)/tasks/\(taskID)/skip", method: "POST", body: ["reason": reason])))
    }
    func spokenSteps(_ id: String) async throws -> Data { try await Self.send(request("visits/\(id)/steps.wav")) }
    func spokenInstructions(visitID: String, shotID: String) async throws -> Data { try await Self.send(request("visits/\(visitID)/shots/\(shotID)/speech.wav")) }
    func spokenCheck(visitID: String, assetID: String) async throws -> Data { try await Self.send(request("visits/\(visitID)/assets/\(assetID)/speech.wav")) }
    /// A link for one live connection. It expires within seconds.
    func liveURL() async throws -> URL {
        struct Reply: Decodable { let url: URL }
        var request = try request("live", method: "POST")
        request.timeoutInterval = 8
        let url = try Self.decoder.decode(Reply.self, from: try await Self.send(request)).url
        // Speech only travels encrypted.
        guard url.scheme == "wss" else { throw URLError(.appTransportSecurityRequiresSecureConnection) }
        return url
    }
    func transcript(visitID: String, assetID: String) async throws -> [SpokenSegment] {
        struct Reply: Decodable { let segments: [SpokenSegment] }
        return try Self.decoder.decode(Reply.self, from: try await Self.send(request("visits/\(visitID)/assets/\(assetID)/transcript"))).segments
    }
    func deleteAsset(visitID: String, assetID: String) async throws -> Visit {
        try Self.decoder.decode(Visit.self, from: try await Self.send(request("visits/\(visitID)/assets/\(assetID)", method: "DELETE")))
    }
    func content(visitID: String, assetID: String) async throws -> Data { try await Self.send(request("visits/\(visitID)/assets/\(assetID)")) }

    func uploadRequest(for capture: Capture) throws -> URLRequest {
        var request = try request("visits/\(capture.visitID)/assets/\(capture.id)", method: "PUT")
        var query = [
            URLQueryItem(name: "kind", value: capture.kind.rawValue),
            URLQueryItem(name: "name", value: capture.fileName),
            URLQueryItem(name: "capturedAt", value: capture.capturedAt.formatted(ServerDate.style)),
        ]
        if let shot = capture.shotID { query.append(URLQueryItem(name: "slot", value: shot)) }
        if let task = capture.taskID { query.append(URLQueryItem(name: "task", value: task)) }
        if let consent = capture.consentAt { query.append(URLQueryItem(name: "consentAt", value: consent.formatted(ServerDate.style))) }
        request.url?.append(queryItems: query)
        request.setValue(capture.sha256, forHTTPHeaderField: "X-Content-SHA256")
        request.setValue(capture.kind.mimeType, forHTTPHeaderField: "Content-Type")
        return request
    }
}
