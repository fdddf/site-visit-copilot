import SwiftUI

/// What the camera is opened for.
struct CaptureTarget: Identifiable, Hashable {
    let shotID: String?
    let taskID: String?
    let title: String
    let help: String
    var isRetake = false
    var kind = Capture.Kind.photo
    var id: String { (shotID ?? "free") + (taskID ?? "") }

    /// The next photo to take: retakes first, then required photos in checklist order.
    static func next(in visit: Visit, captures: [Capture], skipping skipped: Set<String> = []) -> CaptureTarget? {
        let open = visit.shots.filter { $0.required && !skipped.contains($0.id) }.compactMap { shot -> (Shot, Bool)? in
            switch ShotState.of(shot, assets: visit.assets, captures: captures) {
            case .missing: (shot, false)
            case .retake: (shot, true)
            default: nil
            }
        }
        guard let (shot, isRetake) = open.first(where: { $0.1 }) ?? open.first else { return nil }
        return CaptureTarget(shotID: shot.id, taskID: nil, title: shot.title, help: shot.help, isRetake: isRetake)
    }
}

/// The one thing to do next, so the worker doesn't have to scan the whole list.
struct NextShotCard: View {
    let title: String
    let help: String
    let isRetake: Bool
    let capture: () -> Void

    var body: some View {
        Button(action: capture) {
            HStack(spacing: 14) {
                Image(systemName: isRetake ? "arrow.counterclockwise" : "camera.fill")
                    .font(.title2)
                    .foregroundStyle(.white)
                    .frame(width: 56, height: 56)
                    .background(isRetake ? Color.attention : Color.brand, in: .rect(cornerRadius: 14))
                VStack(alignment: .leading, spacing: 3) {
                    Text(isRetake ? "Retake" : "Next photo").font(.subheadline.weight(.semibold)).foregroundStyle(isRetake ? Color.attention : Color.brand)
                    Text(title).font(.headline).foregroundStyle(Color.primary)
                    if !help.isEmpty { Text(help).font(.subheadline).foregroundStyle(Color.secondary).lineLimit(2) }
                }
                .multilineTextAlignment(.leading)
                Spacer(minLength: 0)
                Image(systemName: "chevron.right").foregroundStyle(.tertiary)
            }
            .padding(.vertical, 6)
        }
        .accessibilityHint("Opens the camera")
    }
}

/// A photo slot that already has something: the worker sees it large, and why it does or doesn't count.
struct ShotSheet: View {
    @Environment(\.dismiss) private var dismiss
    @Environment(FieldStore.self) private var store
    let visitID: String
    let shot: Shot
    let canCapture: Bool
    let capture: () -> Void

    var body: some View {
        NavigationStack {
            if let visit = store.visit(visitID) {
                let captures = store.captures(for: visitID)
                let state = ShotState.of(shot, assets: visit.assets, captures: captures)
                let remote = visit.assets.filter { $0.slot == shot.id }
                let known = Set(remote.map(\.id))
                let photos = (remote.map { ($0.id, $0.capturedAt, $0.check?.message ?? "") }
                    + captures.filter { $0.shotID == shot.id && !known.contains($0.id) }.map { ($0.id, $0.capturedAt, "") })
                    .sorted { $0.1 > $1.1 }
                List {
                    Section {
                        ShotStatus(state: state, isRequired: shot.required)
                        if !shot.help.isEmpty { Text(shot.help).foregroundStyle(.secondary) }
                        if photos.isEmpty && state == .done { Text("A photo taken for another item also shows this.").foregroundStyle(.secondary) }
                    }
                    ForEach(photos, id: \.0) { photo in
                        Section {
                            PhotoThumbnail(visitID: visitID, assetID: photo.0).aspectRatio(4 / 3, contentMode: .fit)
                                .listRowInsets(EdgeInsets())
                            if !photo.2.isEmpty { Label(photo.2, systemImage: "exclamationmark.bubble").foregroundStyle(.attention) }
                            if canCapture, remote.first(where: { $0.id == photo.0 }).map({ $0.mine == true }) ?? true {
                                DeleteButton(title: "Delete photo", assetID: photo.0, visitID: visitID)
                            }
                        } footer: {
                            Text(photo.1, format: .dateTime.hour().minute())
                        }
                    }
                }
                .navigationTitle(shot.title)
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
                .safeAreaInset(edge: .bottom) {
                    if canCapture {
                        Button(state == .done ? "Take another photo" : "Take the photo", systemImage: "camera", action: capture)
                            .buttonStyle(.primary)
                            .padding()
                            .background(.bar)
                    }
                }
            }
        }
    }
}

struct VisitView: View {
    @Environment(FieldStore.self) private var store
    @Environment(VoiceGuide.self) private var guide
    @Environment(ConversationRecorder.self) private var conversation
    @State private var isAskingConsent = false
    @State private var isShowingLiveText = false
    @State private var opensLiveText = false
    @State private var isImporting = false
    @State private var importedAudio: ImportedAudio?
    let visitID: String
    @State private var target: CaptureTarget?
    @State private var noteTask: FollowUp?
    @State private var isRecording = false
    @State private var isFinishing = false
    @State private var isChoosingAfterFinish: CaptureTarget?
    @State private var openShot: Shot?

    var body: some View {
        if let visit = store.visit(visitID) {
            let captures = store.captures(for: visitID)
            let canCapture = visit.status.acceptsCaptures && !store.finishing.contains(visitID)
            List {
                VisitHeader(address: visit.address, date: visit.scheduledAt, progress: VisitProgress(visit: visit, captures: captures))
                SyncNotice()
                if canCapture, let next = nextTarget(visit, captures) {
                    NextShotCard(title: next.title, help: next.help, isRetake: next.isRetake) { target = next }
                }
                if !visit.tasks.isEmpty {
                    Section("Your office needs") {
                        ForEach(visit.tasks) { task in
                            FollowUpRow(task: task, visitID: visitID,
                                        isAnswered: visit.assets.contains { $0.taskId == task.id } || captures.contains { $0.taskID == task.id },
                                        capture: { open(task, in: visit) })
                                .disabled(!canCapture)
                        }
                    }
                }
                ShotSections(shots: visit.shots, assets: visit.assets, captures: captures, visitID: visitID) { shot in
                    // An empty slot goes straight to the camera. Otherwise the worker first sees what is already there.
                    if ShotState.of(shot, assets: visit.assets, captures: captures) == .missing, canCapture {
                        target = CaptureTarget(shotID: shot.id, taskID: nil, title: shot.title, help: shot.help)
                    } else {
                        openShot = shot
                    }
                }
                .disabled(!canCapture)
                ExtrasSection(visitID: visitID, assets: visit.assets, captures: captures, canDelete: canCapture)
            }
            .listStyle(.insetGrouped)
            .navigationTitle(visit.customer)
            .refreshable { await store.refresh(visitID) }
            .safeAreaInset(edge: .top) {
                if conversation.isRecording { RecordingBar().padding(.horizontal).padding(.vertical, 8).background(.bar) }
            }
            .safeAreaInset(edge: .bottom) {
                VisitActions(status: visit.status, isWaitingToSend: store.finishing.contains(visitID), waiting: store.waitingCount(for: visitID),
                             addPhoto: { target = CaptureTarget(shotID: nil, taskID: nil, title: String(localized: "Extra photo"), help: String(localized: "Anything else the office should see")) },
                             addDocument: {
                                 target = CaptureTarget(shotID: nil, taskID: nil, title: String(localized: "Document"),
                                                        help: String(localized: "A bill, invoice or quote. Fill the picture, avoid reflections and hold still."), kind: .document)
                             },
                             addAudio: { isImporting = true },
                             addNote: { isRecording = true }, isConversationRunning: conversation.isRecording,
                             addConversation: { isAskingConsent = true },
                             finish: {
                                 conversation.stop() // everything that was said has to be part of the check
                                 isFinishing = true
                             },
                             keepWorking: { store.cancelFinish(visitID) })
            }
            .fullScreenCover(item: $target) { CameraScreen(visitID: visitID, target: $0) }
            .sheet(item: $openShot) { shot in
                ShotSheet(visitID: visitID, shot: shot, canCapture: canCapture) {
                    openShot = nil
                    target = CaptureTarget(shotID: shot.id, taskID: nil, title: shot.title, help: shot.help)
                }
            }
            .sheet(isPresented: $isShowingLiveText) { LiveSheet() }
            .sheet(isPresented: $isAskingConsent, onDismiss: {
                // One sheet has to close before the next can open.
                isShowingLiveText = opensLiveText
                opensLiveText = false
            }) { ConsentSheet(visitID: visitID) { opensLiveText = true } }
            .sheet(item: $importedAudio) { ImportConsentSheet(visitID: visitID, audio: $0) }
            .fileImporter(isPresented: $isImporting, allowedContentTypes: [.audio]) { result in
                do { importedAudio = try ImportedAudio(result.get()) } catch { store.message = error.localizedDescription }
            }
            .task(id: visit.shots) { await guide.prepare(visit, store: store) }
            .sheet(isPresented: $isRecording) { RecorderView(visitID: visitID, taskID: nil, prompt: "Say what you saw or what the customer told you.") }
            .sheet(item: $noteTask) { RecorderView(visitID: visitID, taskID: $0.id, prompt: "\($0.title)\n\($0.instructions)") }
            .sheet(isPresented: $isFinishing, onDismiss: {
                target = isChoosingAfterFinish
                isChoosingAfterFinish = nil
            }) {
                FinishView(visitID: visitID) { isChoosingAfterFinish = $0 }
            }
            .task(id: isWaitingForServer(visit, captures)) {
                // Photo checks and the full check take seconds, so look more often while one is open.
                while isWaitingForServer(visit, captures), !Task.isCancelled {
                    try? await Task.sleep(for: .seconds(3))
                    await store.refresh(visitID)
                    guard let now = store.visit(visitID), isWaitingForServer(now, store.captures(for: visitID)) else { return }
                }
            }
        } else {
            ContentUnavailableView("This visit is no longer assigned to you", systemImage: "person.crop.circle.badge.xmark",
                                   description: Text("Files you haven't sent yet are still listed under Visits."))
        }
    }

    private func nextTarget(_ visit: Visit, _ captures: [Capture]) -> CaptureTarget? {
        CaptureTarget.next(in: visit, captures: captures)
    }

    private func isWaitingForServer(_ visit: Visit, _ captures: [Capture]) -> Bool {
        visit.check.running || visit.assets.contains(where: \.isPending)
            || captures.contains { $0.state == .waiting }
    }
    private func open(_ task: FollowUp, in visit: Visit) {
        guard task.kind == .photo else {
            // Both need the microphone.
            if conversation.isRecording { store.message = String(localized: "Stop the conversation recording first.") } else { noteTask = task }
            return
        }
        let shot = visit.shots.first { $0.id == task.slot }
        target = CaptureTarget(shotID: task.slot, taskID: task.id, title: task.title, help: task.instructions.isEmpty ? (shot?.help ?? "") : task.instructions)
    }
}

struct VisitHeader: View {
    let address: String
    let date: Date
    let progress: VisitProgress
    @Environment(\.openURL) private var openURL

    var body: some View {
        HStack(spacing: 16) {
            VStack(alignment: .leading, spacing: 6) {
                Text(date, format: .dateTime.weekday(.wide).day().month().hour().minute()).foregroundStyle(.secondary)
                if !address.isEmpty {
                    Button {
                        var maps = URLComponents(string: "https://maps.apple.com/")
                        maps?.queryItems = [URLQueryItem(name: "q", value: address)]
                        if let url = maps?.url { openURL(url) }
                    } label: {
                        Label(address, systemImage: "mappin.and.ellipse").multilineTextAlignment(.leading)
                    }
                    .buttonStyle(.borderless)
                }
                Text(progress.done == progress.total ? "All required photos are done" : "\(progress.total - progress.done) required photos to go").font(.headline)
            }
            Spacer(minLength: 0)
            ProgressRing(progress: progress).frame(width: 64, height: 64)
        }
        .padding(.vertical, 4)
    }
}

struct FollowUpRow: View {
    @Environment(FieldStore.self) private var store
    let task: FollowUp
    let visitID: String
    let isAnswered: Bool
    let capture: () -> Void
    @State private var isSkipping = false
    @State private var reason = ""

    var body: some View {
        Button(action: capture) {
            HStack(spacing: 12) {
                Image(systemName: isAnswered ? "checkmark.circle.fill" : task.kind == .photo ? "camera.fill" : "mic.fill")
                    .font(.title3)
                    .foregroundStyle(isAnswered ? Color.brand : Color.attention)
                    .frame(width: 32)
                VStack(alignment: .leading, spacing: 3) {
                    Text(task.title).font(.headline).foregroundStyle(Color.primary)
                    if !task.instructions.isEmpty { Text(task.instructions).foregroundStyle(Color.secondary) }
                }
            }
            .padding(.vertical, 6)
        }
        .swipeActions {
            if !isAnswered { Button("Can't do this") { isSkipping = true }.tint(.attention) }
        }
        .accessibilityAction(named: "Can't do this") { isSkipping = true }
        .contextMenu { if !isAnswered { Button("Can't do this", systemImage: "xmark.circle") { isSkipping = true } } }
        .alert("Why can't you do this?", isPresented: $isSkipping) {
            TextField("Reason", text: $reason)
            Button("Send to office") { Task { await store.skip(task, visitID: visitID, reason: reason.trimmingCharacters(in: .whitespaces)) } }
                .disabled(reason.trimmingCharacters(in: .whitespaces).isEmpty)
            Button("Cancel", role: .cancel) {}
        }
    }
}

struct ShotSections: View {
    let shots: [Shot]
    let assets: [RemoteAsset]
    let captures: [Capture]
    let visitID: String
    let capture: (Shot) -> Void

    private var sections: [(name: String, shots: [Shot])] {
        var order: [String] = []
        for shot in shots where !order.contains(shot.section) { order.append(shot.section) }
        return order.map { name in (name, shots.filter { $0.section == name }) }
    }

    var body: some View {
        ForEach(sections, id: \.name) { section in
            Section(section.name) {
                ForEach(section.shots) { shot in
                    Button { capture(shot) } label: {
                        ShotRow(title: shot.title, isRequired: shot.required, visitID: visitID,
                                photoIDs: photoIDs(for: shot), state: .of(shot, assets: assets, captures: captures))
                    }
                }
            }
        }
    }

    private func photoIDs(for shot: Shot) -> [String] {
        let remote = assets.filter { $0.slot == shot.id }.map { ($0.id, $0.capturedAt) }
        let known = Set(remote.map(\.0))
        let local = captures.filter { $0.shotID == shot.id && !known.contains($0.id) }.map { ($0.id, $0.capturedAt) }
        return (remote + local).sorted { $0.1 > $1.1 }.map(\.0)
    }
}

struct ShotRow: View {
    let title: String
    let isRequired: Bool
    let visitID: String
    let photoIDs: [String]
    let state: ShotState

    var body: some View {
        HStack(spacing: 12) {
            if let newest = photoIDs.first {
                PhotoThumbnail(visitID: visitID, assetID: newest).frame(width: 56, height: 56)
            } else {
                Image(systemName: state == .done ? "checkmark" : "camera")
                    .font(.title3)
                    .foregroundStyle(.brand)
                    .frame(width: 56, height: 56)
                    .background(Color.brand.opacity(0.1), in: .rect(cornerRadius: 12))
            }
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.body.weight(.medium)).foregroundStyle(Color.primary).multilineTextAlignment(.leading)
                ShotStatus(state: state, isRequired: isRequired)
            }
            Spacer(minLength: 0)
        }
        .padding(.vertical, 4)
        .contentShape(.rect)
    }
}

struct ShotStatus: View {
    let state: ShotState
    let isRequired: Bool

    var body: some View {
        switch state {
        case .missing: Text(isRequired ? "Photo needed" : "Optional").foregroundStyle(Color.secondary)
        case .uploading: Label("Saved, waiting to be sent", systemImage: "arrow.up.circle").foregroundStyle(Color.secondary)
        case .checking: Label("Checking the photo…", systemImage: "sparkle.magnifyingglass").foregroundStyle(Color.secondary)
        case .done: Label("Done", systemImage: "checkmark.circle.fill").foregroundStyle(.brand)
        case .retake(let reason):
            Label(reason.isEmpty ? String(localized: "Please retake") : reason, systemImage: "arrow.counterclockwise.circle.fill")
                .foregroundStyle(.attention)
                .multilineTextAlignment(.leading)
        }
    }
}

struct OpenPhoto: Identifiable { let id: String }

struct ExtrasSection: View {
    @State private var openMaterial: RemoteAsset?
    @State private var openPhoto: OpenPhoto?
    let visitID: String
    let assets: [RemoteAsset]
    let captures: [Capture]
    let canDelete: Bool

    private var remoteIDs: Set<String> { Set(assets.map(\.id)) }
    private var notes: [RemoteAsset] { assets.filter { $0.kind != .photo } }
    private var extraPhotoIDs: [String] {
        assets.filter { $0.kind == .photo && $0.slot == nil }.map(\.id)
            + captures.filter { $0.kind == .photo && $0.shotID == nil && !remoteIDs.contains($0.id) }.map(\.id)
    }
    private var unsent: [Capture] {
        captures.filter { capture in
            if remoteIDs.contains(capture.id) { return false }
            if case .rejected = capture.state { return true }
            return capture.kind != .photo
        }
    }

    var body: some View {
        if !notes.isEmpty || !unsent.isEmpty {
            Section("Recordings, documents and unsent files") {
                ForEach(notes) { note in
                    Button { openMaterial = note } label: { MaterialRow(asset: note).foregroundStyle(Color.primary) }
                        .disabled(note.kind == .other)
                        .accessibilityHint("Opens the original and its text")
                }
                ForEach(unsent) { UnsentCaptureRow(capture: $0) }
            }
            .sheet(item: $openMaterial) { MaterialSheet(visitID: visitID, asset: $0, canDelete: canDelete && $0.mine == true) }
        }
        if !extraPhotoIDs.isEmpty {
            Section("Other photos") {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(extraPhotoIDs, id: \.self) { id in
                            Button { openPhoto = OpenPhoto(id: id) } label: { PhotoThumbnail(visitID: visitID, assetID: id).frame(width: 88, height: 88) }
                                .buttonStyle(.borderless)
                                .accessibilityLabel("Open photo")
                        }
                    }
                }
                .scrollIndicators(.hidden)
            }
            .sheet(item: $openPhoto) { photo in
                PhotoSheet(visitID: visitID, assetID: photo.id,
                           canDelete: canDelete && (assets.first { $0.id == photo.id }.map { $0.mine == true } ?? true))
            }
        }
    }
}

struct MaterialRow: View {
    let asset: RemoteAsset

    private var symbol: String {
        switch asset.kind {
        case .conversation: "person.2.wave.2"
        case .document: "doc.text"
        default: "waveform"
        }
    }

    var body: some View {
        Label {
            if let check = asset.check, check.verdict == .retake {
                Text(check.message).foregroundStyle(.attention)
            } else if asset.isPending {
                Text(asset.kind == .document ? "Reading the document…" : "Turning speech into text…").foregroundStyle(.secondary)
            } else if asset.kind == .conversation, let speakers = asset.speakers, speakers > 0 {
                Text("Conversation, \(speakers) speakers recognised")
            } else if let text = asset.transcript, !text.isEmpty {
                Text(verbatim: text).lineLimit(4)
            } else {
                Text(asset.kind == .document ? "No text was found" : "No speech was recognised")
            }
        } icon: {
            Image(systemName: symbol)
        }
    }
}

struct PhotoThumbnail: View {
    @Environment(FieldStore.self) private var store
    let visitID: String
    let assetID: String
    @State private var image: UIImage?

    var body: some View {
        Color.secondary.opacity(0.15)
            .overlay { if let image { Image(uiImage: image).resizable().scaledToFill() } }
            .clipShape(.rect(cornerRadius: 12))
            .accessibilityHidden(true)
            .task(id: assetID) {
                if let cached = ThumbnailCache.shared.object(forKey: assetID as NSString) { return image = cached }
                guard let data = await store.photoData(visitID: visitID, assetID: assetID),
                      let thumbnail = await PhotoTools.thumbnail(data) else { return }
                ThumbnailCache.shared.setObject(thumbnail, forKey: assetID as NSString)
                image = thumbnail
            }
    }
}

enum ThumbnailCache {
    static let shared = NSCache<NSString, UIImage>()
}

struct VisitActions: View {
    let status: Visit.Status
    let isWaitingToSend: Bool
    let waiting: Int
    let addPhoto: () -> Void
    let addDocument: () -> Void
    let addAudio: () -> Void
    let addNote: () -> Void
    let isConversationRunning: Bool
    let addConversation: () -> Void
    let finish: () -> Void
    let keepWorking: () -> Void

    var body: some View {
        VStack(spacing: 10) {
            if isWaitingToSend {
                Label(waiting > 0 ? "Finished. It will be sent once \(waiting) files have arrived." : "Finished. Sending to your office…", systemImage: "paperplane")
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button("Keep working on this visit", action: keepWorking).frame(minHeight: 44)
            } else if status.acceptsCaptures {
                HStack(spacing: 6) {
                    Menu {
                        Button("Voice note", systemImage: "mic", action: addNote).disabled(isConversationRunning)
                        Button("Document", systemImage: "doc.text.viewfinder", action: addDocument)
                        Button("Audio file", systemImage: "waveform.badge.plus", action: addAudio)
                        Button("Another photo", systemImage: "camera", action: addPhoto)
                    } label: {
                        BarLabel(title: "Add", systemImage: "plus")
                    }
                    .accessibilityLabel("Add a note, document or photo")
                    Button(action: addConversation) { BarLabel(title: "Record", systemImage: "person.2.wave.2") }
                        .disabled(isConversationRunning)
                        .accessibilityLabel("Record the conversation")
                    Button("Check and finish", action: finish).buttonStyle(.primary).padding(.leading, 6)
                }
            } else {
                Label(status.title, systemImage: "checkmark.seal").font(.headline).frame(maxWidth: .infinity, minHeight: 44)
            }
        }
        .padding(.horizontal)
        .padding(.vertical, 10)
        .background(.bar)
    }
}

struct BarLabel: View {
    let title: LocalizedStringKey
    let systemImage: String

    var body: some View {
        VStack(spacing: 3) {
            Image(systemName: systemImage).font(.title3)
            Text(title).font(.caption2.weight(.medium))
        }
        .frame(width: 58, height: 56)
        .contentShape(.rect)
    }
}
