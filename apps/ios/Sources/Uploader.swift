import Foundation

/// Uploads run in a background session: iOS continues them while the app is suspended or the phone is locked,
/// and waits by itself until there is a connection.
nonisolated final class Uploader: NSObject, URLSessionDataDelegate, @unchecked Sendable {
    enum Outcome: Sendable {
        case stored
        case rejected(String)
        case signedOut
        /// Worth trying again later.
        case interrupted
    }
    static let sessionID = "com.mzjpg.sitevisit.uploads"
    static let shared = Uploader()

    /// Both are set once, on the main actor, before the session is first used.
    @MainActor var onFinish: ((String, Outcome) -> Void)?
    @MainActor var backgroundCompletion: (() -> Void)?

    private let lock = NSLock()
    private var bodies: [Int: Data] = [:]
    private var session: URLSession!

    override init() {
        super.init()
        let configuration = URLSessionConfiguration.background(withIdentifier: Self.sessionID)
        configuration.sessionSendsLaunchEvents = true
        configuration.isDiscretionary = false
        configuration.httpMaximumConnectionsPerHost = 3
        configuration.timeoutIntervalForResource = 7 * 24 * 3600
        session = URLSession(configuration: configuration, delegate: self, delegateQueue: nil)
    }

    /// Ids already being uploaded, including uploads started before the app was last closed.
    func activeIDs() async -> Set<String> {
        Set(await session.allTasks.filter { $0.state == .running || $0.state == .suspended }.compactMap(\.taskDescription))
    }
    func start(id: String, request: URLRequest, file: URL) {
        let task = session.uploadTask(with: request, fromFile: file)
        task.taskDescription = id
        task.resume()
    }
    func cancel(id: String) async {
        for task in await session.allTasks where task.taskDescription == id { task.cancel() }
    }
    func cancelAll() async {
        for task in await session.allTasks { task.cancel() }
    }

    static func outcome(status: Int?, body: Data) -> Outcome {
        switch status {
        case .some(200..<300): .stored
        case 401: .signedOut
        case 400, 404, 409, 413: .rejected(API.failure(status: status ?? 0, body: body).message)
        default: .interrupted
        }
    }

    func urlSession(_ session: URLSession, dataTask: URLSessionDataTask, didReceive data: Data) {
        lock.withLock { bodies[dataTask.taskIdentifier, default: Data()].append(data) }
    }
    func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: (any Error)?) {
        let body = lock.withLock { bodies.removeValue(forKey: task.taskIdentifier) } ?? Data()
        guard let id = task.taskDescription else { return }
        let status = error == nil ? (task.response as? HTTPURLResponse)?.statusCode : nil
        let outcome = Self.outcome(status: status, body: body)
        Task { @MainActor in self.onFinish?(id, outcome) }
    }
    func urlSessionDidFinishEvents(forBackgroundURLSession session: URLSession) {
        Task { @MainActor in
            self.backgroundCompletion?()
            self.backgroundCompletion = nil
        }
    }
}
