import SwiftUI

/// What the camera is opened for.
struct CaptureTarget: Identifiable, Hashable {
    let shotID: String?
    let taskID: String?
    let title: String
    let help: String
    var id: String { (shotID ?? "free") + (taskID ?? "") }
}

struct VisitView: View {
    @Environment(FieldStore.self) private var store
    let visitID: String
    @State private var target: CaptureTarget?
    @State private var noteTask: FollowUp?
    @State private var isRecording = false
    @State private var isFinishing = false
    @State private var isChoosingAfterFinish: CaptureTarget?

    var body: some View {
        if let visit = store.visit(visitID) {
            let captures = store.captures(for: visitID)
            let canCapture = visit.status.acceptsCaptures && !store.finishing.contains(visitID)
            List {
                VisitHeader(address: visit.address, date: visit.scheduledAt, progress: VisitProgress(visit: visit, captures: captures))
                SyncNotice()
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
                    target = CaptureTarget(shotID: shot.id, taskID: nil, title: shot.title, help: shot.help)
                }
                .disabled(!canCapture)
                ExtrasSection(visitID: visitID, assets: visit.assets, captures: captures)
            }
            .listStyle(.insetGrouped)
            .navigationTitle(visit.customer)
            .refreshable { await store.refresh(visitID) }
            .safeAreaInset(edge: .bottom) {
                VisitActions(status: visit.status, isWaitingToSend: store.finishing.contains(visitID), waiting: store.waitingCount(for: visitID),
                             addPhoto: { target = CaptureTarget(shotID: nil, taskID: nil, title: String(localized: "Extra photo"), help: String(localized: "Anything else the office should see")) },
                             addNote: { isRecording = true }, finish: { isFinishing = true },
                             keepWorking: { store.cancelFinish(visitID) })
            }
            .fullScreenCover(item: $target) { CameraScreen(visitID: visitID, target: $0) }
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

    private func isWaitingForServer(_ visit: Visit, _ captures: [Capture]) -> Bool {
        visit.check.running || visit.assets.contains { $0.kind == .photo ? $0.check == nil : $0.transcript == nil }
            || captures.contains { $0.state == .waiting }
    }
    private func open(_ task: FollowUp, in visit: Visit) {
        guard task.kind == .photo else { return noteTask = task }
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

struct ExtrasSection: View {
    let visitID: String
    let assets: [RemoteAsset]
    let captures: [Capture]

    private var remoteIDs: Set<String> { Set(assets.map(\.id)) }
    private var notes: [RemoteAsset] { assets.filter { $0.kind == .voice } }
    private var extraPhotoIDs: [String] {
        assets.filter { $0.kind == .photo && $0.slot == nil }.map(\.id)
            + captures.filter { $0.kind == .photo && $0.shotID == nil && !remoteIDs.contains($0.id) }.map(\.id)
    }
    private var unsent: [Capture] {
        captures.filter { capture in
            if remoteIDs.contains(capture.id) { return false }
            if case .rejected = capture.state { return true }
            return capture.kind == .voice
        }
    }

    var body: some View {
        if !notes.isEmpty || !unsent.isEmpty {
            Section("Voice notes and unsent files") {
                ForEach(notes) { note in
                    Label {
                        if let text = note.transcript { Text(text.isEmpty ? String(localized: "No speech was recognised") : text) } else { Text("Turning speech into text…").foregroundStyle(.secondary) }
                    } icon: { Image(systemName: "waveform") }
                }
                ForEach(unsent) { UnsentCaptureRow(capture: $0) }
            }
        }
        if !extraPhotoIDs.isEmpty {
            Section("Other photos") {
                ScrollView(.horizontal) {
                    HStack {
                        ForEach(extraPhotoIDs, id: \.self) { PhotoThumbnail(visitID: visitID, assetID: $0).frame(width: 88, height: 88) }
                    }
                }
                .scrollIndicators(.hidden)
            }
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
    let addNote: () -> Void
    let finish: () -> Void
    let keepWorking: () -> Void

    var body: some View {
        VStack(spacing: 10) {
            if isWaitingToSend {
                Label(waiting > 0 ? "Finished. It will be sent once \(waiting) files have arrived." : "Finished. Sending to your office…", systemImage: "paperplane")
                    .frame(maxWidth: .infinity, alignment: .leading)
                Button("Keep working on this visit", action: keepWorking).frame(minHeight: 44)
            } else if status.acceptsCaptures {
                HStack(spacing: 10) {
                    Button(action: addPhoto) { Image(systemName: "camera").frame(width: 56, height: 56) }
                        .accessibilityLabel("Add another photo")
                    Button(action: addNote) { Image(systemName: "mic").frame(width: 56, height: 56) }
                        .accessibilityLabel("Record a voice note")
                    Button("Check and finish", action: finish).buttonStyle(.primary)
                }
                .font(.title3)
            } else {
                Label(status.title, systemImage: "checkmark.seal").font(.headline).frame(maxWidth: .infinity, minHeight: 44)
            }
        }
        .padding(.horizontal)
        .padding(.vertical, 10)
        .background(.bar)
    }
}
