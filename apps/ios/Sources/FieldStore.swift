import CryptoKit
import Foundation
import Network
import Observation

/// Files and state on this phone. Not in iCloud backups, because they contain customers' homes.
nonisolated struct LocalFiles: Sendable {
    nonisolated struct Snapshot: Codable, Sendable {
        var visits: [Visit] = []
        var captures: [Capture] = []
        /// Visits to submit as soon as all their files have arrived.
        var finishing: Set<String> = []
    }
    let root: URL

    init(root: URL = .applicationSupportDirectory.appending(path: "Field")) throws {
        self.root = root
        try FileManager.default.createDirectory(at: root, withIntermediateDirectories: true)
        var folder = root
        var values = URLResourceValues()
        values.isExcludedFromBackup = true
        try folder.setResourceValues(values)
    }
    private var stateFile: URL { root.appending(path: "state.json") }
    func url(for capture: Capture) -> URL { root.appending(path: capture.fileName) }

    func load() throws -> Snapshot {
        guard FileManager.default.fileExists(atPath: stateFile.path) else { return Snapshot() }
        return try JSONDecoder().decode(Snapshot.self, from: Data(contentsOf: stateFile))
    }
    func save(_ snapshot: Snapshot) throws { try write(JSONEncoder().encode(snapshot), to: stateFile) }
    /// Encrypted until the first unlock after a restart, so background uploads can still read the files.
    func write(_ data: Data, to url: URL) throws {
        try data.write(to: url, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }
    func remove(_ capture: Capture) { try? FileManager.default.removeItem(at: url(for: capture)) }
}

@Observable
final class FieldStore {
    private(set) var connection: Connection?
    private(set) var visits: [Visit] = []
    private(set) var captures: [Capture] = []
    private(set) var finishing: Set<String> = []
    private(set) var isOnline = true
    private(set) var isRefreshing = false
    /// The office disconnected this phone. Unsent files are kept.
    private(set) var isSignedOut = false
    /// Saved data couldn't be read. Nothing is overwritten until the worker has seen this.
    private(set) var storageProblem: String?
    var message: String?

    @ObservationIgnored private let files: LocalFiles
    @ObservationIgnored private let uploader: Uploader
    @ObservationIgnored private let monitor = NWPathMonitor()
    @ObservationIgnored private var isSubmitting: Set<String> = []

    init(files: LocalFiles, uploader: Uploader = .shared, connection: Connection? = ConnectionVault.load()) {
        self.files = files
        self.uploader = uploader
        self.connection = connection
        do {
            let saved = try files.load()
            visits = saved.visits
            captures = saved.captures
            finishing = saved.finishing
        } catch {
            storageProblem = "The saved visits couldn't be read. Don't delete the app: your photos are still on this phone. Please contact your office."
        }
    }

    func start() {
        uploader.onFinish = { [weak self] id, outcome in self?.uploadFinished(id, outcome) }
        monitor.pathUpdateHandler = { [weak self] path in
            let online = path.status == .satisfied
            Task { @MainActor in
                guard let self else { return }
                let isBack = online && !self.isOnline
                self.isOnline = online
                if isBack { await self.refresh() }
            }
        }
        monitor.start(queue: .global(qos: .utility))
    }

    // MARK: Reading

    func visit(_ id: String) -> Visit? { visits.first { $0.id == id } }
    func captures(for visitID: String) -> [Capture] { captures.filter { $0.visitID == visitID } }
    func fileURL(_ capture: Capture) -> URL { files.url(for: capture) }
    var waitingCount: Int { captures.count { $0.state == .waiting } }
    func waitingCount(for visitID: String) -> Int { captures.count { $0.visitID == visitID && $0.state == .waiting } }
    private var api: API? { isSignedOut ? nil : connection.map(API.init) }

    // MARK: Connection

    func pair(_ link: PairingLink, deviceName: String) async throws {
        // Unsent files belong to the first office. Sending them to another server would leak customer data.
        if let connection, connection.server != link.server, !captures.allSatisfy({ $0.state == .uploaded }) {
            throw APIError(status: 0, message: "This phone still has files that weren't sent to \(connection.server.host() ?? "the other office"). Connect to that office again first.")
        }
        let isNewOffice = connection?.server != link.server
        let new = try await API.pair(link, deviceName: deviceName)
        try ConnectionVault.save(new)
        await uploader.cancelAll() // they still use the old token; refresh starts them again
        if isNewOffice {
            captures.forEach(files.remove)
            visits = []
            captures = []
            finishing = []
        }
        connection = new
        isSignedOut = false
        save()
        await refresh()
    }

    // MARK: Syncing

    func refresh() async {
        guard let api, !isRefreshing else { return }
        isRefreshing = true
        defer { isRefreshing = false }
        do {
            apply(try await api.visits())
        } catch {
            handle(error, showsMessage: false)
        }
        await startUploads()
        await submitFinishedVisits()
    }

    func refresh(_ visitID: String) async {
        guard let api else { return }
        do { replace(try await api.visit(visitID)) } catch { handle(error, showsMessage: false) }
    }

    func apply(_ new: [Visit]) {
        visits = new
        let listed = Set(new.map(\.id))
        let stored = Set(new.flatMap { $0.assets.map(\.id) })
        for index in captures.indices where stored.contains(captures[index].id) { captures[index].state = .uploaded }
        // Only files the server has, for visits that are no longer assigned, are removed from the phone.
        let finished = captures.filter { $0.state == .uploaded && !listed.contains($0.visitID) }
        finished.forEach(files.remove)
        captures.removeAll { $0.state == .uploaded && !listed.contains($0.visitID) }
        finishing.formIntersection(listed)
        new.forEach(removeDeleted)
        save()
    }

    private func replace(_ visit: Visit) {
        if let index = visits.firstIndex(where: { $0.id == visit.id }) { visits[index] = visit } else { visits.append(visit) }
        let stored = Set(visit.assets.map(\.id))
        for index in captures.indices where stored.contains(captures[index].id) { captures[index].state = .uploaded }
        removeDeleted(visit)
        save()
    }

    /// When the office deletes a recording, for example because someone withdrew their agreement, this phone's copy goes too.
    private func removeDeleted(_ visit: Visit) {
        let deleted = Set(visit.deleted ?? [])
        for capture in captures where deleted.contains(capture.id) {
            files.remove(capture)
            Task { await uploader.cancel(id: capture.id) }
        }
        captures.removeAll { deleted.contains($0.id) }
        for id in deleted { ThumbnailCache.shared.removeObject(forKey: id as NSString) }
    }

    // MARK: Capturing

    /// Saves the file and its record on the phone. Only after that does the upload start.
    @discardableResult
    func add(_ data: Data, kind: Capture.Kind, visitID: String, shotID: String? = nil, taskID: String? = nil, consentAt: Date? = nil) throws -> String {
        if let storageProblem { throw APIError(status: 0, message: storageProblem) }
        let hash = SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
        let capture = Capture(id: UUID().uuidString.lowercased(), visitID: visitID, kind: kind, shotID: shotID, taskID: taskID, capturedAt: .now, sha256: hash, consentAt: consentAt)
        try files.write(data, to: files.url(for: capture))
        do {
            try files.save(.init(visits: visits, captures: captures + [capture], finishing: finishing))
        } catch {
            files.remove(capture)
            throw error
        }
        captures.append(capture)
        Task { await startUploads() }
        return capture.id
    }

    /// Only for files the server doesn't have.
    func discard(_ capture: Capture) async {
        guard capture.state != .uploaded else { return }
        captures.removeAll { $0.id == capture.id }
        save()
        await uploader.cancel(id: capture.id)
        files.remove(capture)
    }

    /// Deletes a photo, recording or document everywhere. A file that isn't sent yet only exists here. Otherwise the
    /// server has to confirm it first, so nothing can stay there without anyone noticing.
    func delete(_ assetID: String, visitID: String) async {
        let isStored = visit(visitID)?.assets.contains { $0.id == assetID } ?? false
        if !isStored, let capture = captures.first(where: { $0.id == assetID }), capture.state != .uploaded {
            await discard(capture)
            // It may have arrived just before the upload was cancelled.
            if isOnline, let api, let visit = try? await api.deleteAsset(visitID: visitID, assetID: assetID) { replace(visit) }
            return
        }
        guard isOnline, let api else {
            return message = String(localized: "Deleting this needs a connection, because the office already has it. Please try again later.")
        }
        do {
            replace(try await api.deleteAsset(visitID: visitID, assetID: assetID))
        } catch let error as APIError where error.status == 404 {
            // Perhaps an earlier attempt worked and only its answer got lost. Then the refreshed visit says so.
            await refresh(visitID)
            if visit(visitID)?.assets.contains(where: { $0.id == assetID }) == true { message = error.message }
        } catch { handle(error, showsMessage: true) }
    }
    func liveURL() async -> URL? { try? await api?.liveURL() }
    func transcript(visitID: String, assetID: String) async -> [SpokenSegment]? { try? await api?.transcript(visitID: visitID, assetID: assetID) }

    private func startUploads() async {
        guard let api else { return }
        let active = await uploader.activeIDs()
        for capture in captures where capture.state == .waiting && !active.contains(capture.id) {
            guard FileManager.default.fileExists(atPath: files.url(for: capture).path) else {
                setState(.rejected("The file is missing on this phone. Please capture it again."), for: capture.id)
                continue
            }
            do {
                uploader.start(id: capture.id, request: try api.uploadRequest(for: capture), file: files.url(for: capture))
            } catch {
                handle(error, showsMessage: true)
            }
        }
    }

    private func uploadFinished(_ id: String, _ outcome: Uploader.Outcome) {
        guard let capture = captures.first(where: { $0.id == id }) else { return }
        switch outcome {
        case .stored:
            setState(.uploaded, for: id)
            Task {
                await refresh(capture.visitID)
                await submitFinishedVisits()
            }
        case .rejected(let reason):
            setState(.rejected(reason), for: id)
            if finishing.contains(capture.visitID) {
                message = "A file couldn't be sent, so the visit isn't finished yet. \(reason)"
                setFinishing(capture.visitID, false)
            }
        case .signedOut:
            isSignedOut = true
        case .interrupted:
            Task {
                try? await Task.sleep(for: .seconds(10))
                await startUploads()
            }
        }
    }

    private func setState(_ state: Capture.State, for id: String) {
        guard let index = captures.firstIndex(where: { $0.id == id }) else { return }
        captures[index].state = state
        save()
    }

    // MARK: Finishing

    func startCheck(_ visitID: String) async {
        guard let api else { return }
        do { replace(try await api.startCheck(visitID)) } catch { handle(error, showsMessage: true) }
    }

    /// Works offline: the visit is submitted once every file has arrived.
    func finish(_ visitID: String) async {
        setFinishing(visitID, true)
        await startUploads()
        await submitFinishedVisits()
    }
    func cancelFinish(_ visitID: String) { setFinishing(visitID, false) }

    private func setFinishing(_ visitID: String, _ isFinishing: Bool) {
        if isFinishing { finishing.insert(visitID) } else { finishing.remove(visitID) }
        save()
    }

    private func submitFinishedVisits() async {
        guard let api else { return }
        for visitID in finishing where !isSubmitting.contains(visitID) {
            let own = captures(for: visitID)
            guard own.allSatisfy({ $0.state == .uploaded }) else { continue }
            isSubmitting.insert(visitID)
            defer { isSubmitting.remove(visitID) }
            do {
                let visit = try await api.submit(visitID, assetIDs: own.map(\.id))
                setFinishing(visitID, false)
                replace(visit)
            } catch let error as APIError where error.status == 409 && !error.missingAssets.isEmpty {
                // The server lost something this phone believed it had. The file is still here, so send it again.
                for id in error.missingAssets { setState(.waiting, for: id) }
                await startUploads()
            } catch let error as APIError where (400..<500).contains(error.status) && error.status != 401 && error.status != 429 {
                setFinishing(visitID, false)
                message = error.message
                await refresh(visitID)
            } catch {
                handle(error, showsMessage: false) // no connection: stays in the list and is tried again
            }
        }
    }

    func skip(_ task: FollowUp, visitID: String, reason: String) async {
        guard let api else { return }
        do { replace(try await api.skipTask(task.id, visitID: visitID, reason: reason)) } catch { handle(error, showsMessage: true) }
    }

    func spokenSteps(_ visitID: String) async -> Data? {
        guard let api else { return nil }
        do { return try await api.spokenSteps(visitID) } catch {
            handle(error, showsMessage: true)
            return nil
        }
    }
    func spokenInstructions(visitID: String, shotID: String) async -> Data? { try? await api?.spokenInstructions(visitID: visitID, shotID: shotID) }
    func spokenCheck(visitID: String, assetID: String) async -> Data? { try? await api?.spokenCheck(visitID: visitID, assetID: assetID) }
    func photoData(visitID: String, assetID: String) async -> Data? {
        if let capture = captures.first(where: { $0.id == assetID }), let data = try? Data(contentsOf: files.url(for: capture)) { return data }
        return try? await api?.content(visitID: visitID, assetID: assetID)
    }

    private func save() {
        guard storageProblem == nil else { return }
        do {
            try files.save(.init(visits: visits, captures: captures, finishing: finishing))
        } catch {
            message = "This phone couldn't save its data. Check the free storage."
        }
    }

    private func handle(_ error: any Error, showsMessage: Bool) {
        if let error = error as? APIError, error.status == 401 {
            isSignedOut = true
        } else if showsMessage, !(error is CancellationError) {
            message = error is URLError ? "No connection to the office. Your captures are safe on this phone." : error.localizedDescription
        }
    }
}
