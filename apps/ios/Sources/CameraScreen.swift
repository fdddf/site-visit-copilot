@preconcurrency import AVFoundation
import Observation
import PhotosUI
import SwiftUI

/// Owns the capture session. Its work runs on its own queue, because starting a camera blocks.
nonisolated final class CameraSession: NSObject, AVCapturePhotoCaptureDelegate, @unchecked Sendable {
    let session = AVCaptureSession()
    private let output = AVCapturePhotoOutput()
    private let queue = DispatchQueue(label: "camera")
    private var isConfigured = false
    private var continuation: CheckedContinuation<Data?, Never>? // only used on `queue`

    /// Returns false if there is no camera, as in the simulator.
    func start() async -> Bool {
        await withCheckedContinuation { done in
            queue.async { [self] in
                if !isConfigured {
                    guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
                          let input = try? AVCaptureDeviceInput(device: device) else { return done.resume(returning: false) }
                    session.beginConfiguration()
                    session.sessionPreset = .photo
                    let canConfigure = session.canAddInput(input) && session.canAddOutput(output)
                    if canConfigure {
                        session.addInput(input)
                        session.addOutput(output)
                    }
                    session.commitConfiguration()
                    guard canConfigure else { return done.resume(returning: false) }
                    isConfigured = true
                }
                session.startRunning()
                done.resume(returning: session.isRunning)
            }
        }
    }
    func stop() {
        queue.async { [self] in
            session.stopRunning()
            continuation?.resume(returning: nil)
            continuation = nil
        }
    }
    func takePhoto(flash: Bool) async -> Data? {
        await withCheckedContinuation { done in
            queue.async { [self] in
                guard session.isRunning, continuation == nil else { return done.resume(returning: nil) }
                continuation = done
                let settings = AVCapturePhotoSettings()
                settings.flashMode = flash && output.supportedFlashModes.contains(.on) ? .on : .off
                output.capturePhoto(with: settings, delegate: self)
            }
        }
    }
    func photoOutput(_ output: AVCapturePhotoOutput, didFinishProcessingPhoto photo: AVCapturePhoto, error: (any Error)?) {
        let data = error == nil ? photo.fileDataRepresentation() : nil
        queue.async { [self] in
            continuation?.resume(returning: data)
            continuation = nil
        }
    }
}

struct CameraPreview: UIViewRepresentable {
    let session: AVCaptureSession

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer? { layer as? AVCaptureVideoPreviewLayer }
    }
    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.previewLayer?.session = session
        view.previewLayer?.videoGravity = .resizeAspect
        return view
    }
    func updateUIView(_ view: PreviewView, context: Context) {}
}

@Observable
final class CameraModel {
    enum Phase: Equatable { case starting, ready, denied, unavailable }
    private(set) var phase = Phase.starting
    private(set) var isBusy = false
    var isFlashOn = false
    var photo: PreparedPhoto?
    var error: String?
    /// Only in the simulator: the picture that replaces the camera.
    private(set) var demoPhoto: URL?
    @ObservationIgnored private var demoKey = "*"
    @ObservationIgnored private static var demoTaken: [String: Int] = [:]
    @ObservationIgnored let camera = CameraSession()

    func start() async {
        if !DemoMedia.photos.isEmpty {
            return phase = .ready
        }
        guard await AVCaptureDevice.requestAccess(for: .video) else { return phase = .denied }
        phase = await camera.start() ? .ready : .unavailable
    }
    func showDemo(for title: String) {
        guard !DemoMedia.photos.isEmpty else { return }
        demoKey = DemoMedia.photos.keys.first { title.hasPrefix($0) } ?? "*"
        let choices = DemoMedia.photos[demoKey] ?? []
        demoPhoto = choices.isEmpty ? nil : choices[min(Self.demoTaken[demoKey, default: 0], choices.count - 1)]
    }
    func shoot() async {
        isBusy = true
        defer { isBusy = false }
        if let current = demoPhoto {
            Self.demoTaken[demoKey, default: 0] += 1
            return await use(try? Data(contentsOf: current))
        }
        await use(await camera.takePhoto(flash: isFlashOn))
    }
    func pick(_ item: PhotosPickerItem) async {
        isBusy = true
        defer { isBusy = false }
        await use(try? await item.loadTransferable(type: Data.self))
    }
    private func use(_ data: Data?) async {
        if let data, let prepared = await PhotoTools.prepare(data) { photo = prepared } else { error = String(localized: "That photo didn't work. Please try again.") }
    }
}

struct CameraScreen: View {
    @Environment(FieldStore.self) private var store
    @Environment(VoiceGuide.self) private var guide
    @Environment(ConversationRecorder.self) private var conversation
    @Environment(\.dismiss) private var dismiss
    let visitID: String
    @State private var target: CaptureTarget
    @State private var model = CameraModel()
    @State private var pickedItem: PhotosPickerItem?
    @State private var saved: SavedPhoto?
    /// Photos the worker chose to skip in this session, so "next" moves on.
    @State private var skipped: Set<String> = []
    /// Photos that had already been checked when the camera opened, or whose result has been announced.
    @State private var announced: Set<String> = []
    @State private var feedback: PhotoFeedback?

    init(visitID: String, target: CaptureTarget) {
        self.visitID = visitID
        _target = State(initialValue: target)
    }

    /// Only for guided photos: a free or task photo closes the camera when it's taken.
    private var isGuided: Bool { target.shotID != nil && target.taskID == nil }
    private func next(after shotID: String?) -> CaptureTarget? {
        guard isGuided, let visit = store.visit(visitID) else { return nil }
        // The photo just taken is still being checked, so it counts as done for now.
        return CaptureTarget.next(in: visit, captures: store.captures(for: visitID), skipping: skipped.union([shotID].compactMap(\.self)))
    }
    private func speakTarget() {
        guard let visit = store.visit(visitID), let shot = visit.shots.first(where: { $0.id == target.shotID }) else { return guide.stop() }
        guide.speak(shot, visitID: visitID, store: store)
    }
    /// The check of the previous photo arrives while the worker is already at the next one.
    private func announceChecks() {
        guard let visit = store.visit(visitID) else { return }
        for asset in visit.assets where asset.kind == .photo && !announced.contains(asset.id) {
            guard let check = asset.check else { continue }
            announced.insert(asset.id)
            guard check.verdict != .ok, let shot = visit.shots.first(where: { $0.id == asset.slot }),
                  case .retake = ShotState.of(shot, assets: visit.assets, captures: store.captures(for: visitID)) else { continue }
            feedback = PhotoFeedback(shot: shot, message: check.message)
            guide.speakCheck(of: asset.id, visitID: visitID, store: store)
        }
    }
    private var progress: VisitProgress? { store.visit(visitID).map { VisitProgress(visit: $0, captures: store.captures(for: visitID)) } }

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()
            if let photo = model.photo {
                PhotoReview(photo: photo, retake: { model.photo = nil }, use: { save(photo) })
            } else {
                VStack(spacing: 0) {
                    CameraGuide(title: target.title, help: target.help, isRetake: target.isRetake, progress: isGuided ? progress : nil, saved: saved?.target.title, undo: undo, canSpeak: target.shotID != nil, repeatInstructions: speakTarget, close: { dismiss() },
                                skip: isGuided ? {
                                    skipped.insert(target.shotID ?? "")
                                    if let next = next(after: target.shotID) { target = next } else { dismiss() }
                                } : nil)
                    if let feedback {
                        FeedbackBanner(feedback: feedback) {
                            target = CaptureTarget(shotID: feedback.shot.id, taskID: nil, title: feedback.shot.title, help: feedback.shot.help, isRetake: true)
                            skipped.remove(feedback.shot.id)
                            self.feedback = nil
                        } dismiss: { self.feedback = nil }
                    }
                    CameraContent(phase: model.phase, session: model.camera.session, demoPhoto: model.demoPhoto)
                    CameraControls(canShoot: model.phase == .ready && !model.isBusy, isFlashOn: $model.isFlashOn, pickedItem: $pickedItem) {
                        Task { await model.shoot() }
                    }
                }
            }
        }
        .environment(\.colorScheme, .dark)
        .task {
            announced = Set(store.visit(visitID)?.assets.filter { $0.check != nil }.map(\.id) ?? [])
            speakTarget()
            model.showDemo(for: target.title)
            await model.start()
        }
        .task {
            // The visit screen behind the camera may be paused, so the camera looks for results itself.
            while !Task.isCancelled {
                try? await Task.sleep(for: .seconds(3))
                guard !Task.isCancelled, store.visit(visitID)?.assets.contains(where: \.isPending) == true || store.waitingCount(for: visitID) > 0 else { continue }
                await store.refresh(visitID)
            }
        }
        .onChange(of: target) {
            speakTarget()
            model.showDemo(for: target.title)
        }
        .onChange(of: store.visit(visitID)?.assets) { announceChecks() }
        .onChange(of: model.photo != nil) { _, isReviewing in if isReviewing { guide.stop() } }
        .onDisappear {
            model.camera.stop()
            guide.stop()
        }
        .onChange(of: pickedItem) { _, item in
            guard let item else { return }
            pickedItem = nil
            Task { await model.pick(item) }
        }
        .alert("Photo not saved", isPresented: Binding(get: { model.error != nil }, set: { if !$0 { model.error = nil } })) {} message: { Text(model.error ?? "") }
        .sensoryFeedback(.success, trigger: model.photo != nil) { _, isTaken in isTaken }
    }

    private func undo() {
        guard let last = saved else { return }
        saved = nil
        feedback = nil
        announced.insert(last.id) // its check no longer matters
        target = last.target
        Task { await store.delete(last.id, visitID: visitID) }
    }
    private func save(_ photo: PreparedPhoto) {
        do {
            let id = try store.add(photo.jpeg, kind: target.kind, visitID: visitID, shotID: target.shotID, taskID: target.taskID)
            guard let next = next(after: target.shotID) else { return dismiss() }
            let new = SavedPhoto(id: id, target: target)
            saved = new
            model.photo = nil
            target = next
            Task {
                try? await Task.sleep(for: .seconds(8))
                if saved == new { saved = nil }
            }
        } catch {
            model.error = error.localizedDescription
        }
    }
}

/// The last photo, which can be undone for a moment without leaving the camera.
struct SavedPhoto: Equatable {
    let id: String
    let target: CaptureTarget
}

/// What the AI said about a photo taken earlier in this session.
struct PhotoFeedback: Equatable {
    let shot: Shot
    let message: String
}

struct FeedbackBanner: View {
    let feedback: PhotoFeedback
    let retake: () -> Void
    let dismiss: () -> Void

    var body: some View {
        VStack(alignment: .leading, spacing: 6) {
            Label("Take again: \(feedback.shot.title)", systemImage: "arrow.counterclockwise").font(.headline)
            Text(feedback.message).font(.subheadline)
            HStack {
                Button("Retake now", action: retake).font(.headline).frame(minHeight: 44)
                Spacer()
                Button("Later", action: dismiss).frame(minWidth: 60, minHeight: 44, alignment: .trailing)
            }
        }
        .foregroundStyle(.black)
        .padding(.horizontal)
        .padding(.top, 12)
        .background(Color.attention, in: .rect(cornerRadius: 14))
        .padding(.horizontal, 10)
        .padding(.bottom, 10)
    }
}

struct CameraGuide: View {
    @Environment(VoiceGuide.self) private var guide
    @Environment(ConversationRecorder.self) private var conversation
    let title: String
    let help: String
    let isRetake: Bool
    let progress: VisitProgress?
    let saved: String?
    let undo: () -> Void
    let canSpeak: Bool
    let repeatInstructions: () -> Void
    let close: () -> Void
    let skip: (() -> Void)?

    var body: some View {
        VStack(alignment: .leading, spacing: 10) {
            HStack {
                Button("Done", action: close).font(.headline).frame(minWidth: 44, minHeight: 44, alignment: .leading)
                Spacer()
                if let progress { Text("\(progress.done) of \(progress.total) required").font(.subheadline.monospacedDigit()).foregroundStyle(.white.opacity(0.8)) }
                Spacer()
                Button {
                    guide.isOn.toggle()
                    if guide.isOn { repeatInstructions() }
                } label: {
                    Image(systemName: guide.isOn ? "speaker.wave.2.fill" : "speaker.slash.fill").frame(width: 44, height: 44)
                }
                .accessibilityLabel("Spoken instructions")
                .accessibilityValue(guide.isOn ? "On" : "Off")
                if let skip { Button("Skip", action: skip).frame(minWidth: 44, minHeight: 44, alignment: .trailing) }
            }
            if conversation.isRecording { RecordingBar(note: "Spoken instructions are off while recording.") }
            if let saved {
                HStack {
                    Label("Saved: \(saved)", systemImage: "checkmark.circle.fill").font(.subheadline).foregroundStyle(Color(red: 0.5, green: 0.88, blue: 0.77))
                    Spacer(minLength: 0)
                    Button("Undo", action: undo).font(.headline).frame(minWidth: 60, minHeight: 44, alignment: .trailing)
                        .accessibilityHint("Deletes this photo so you can take it again")
                }
                .transition(.opacity)
            }
            HStack(alignment: .top) {
                Text(isRetake ? "Retake: \(title)" : title).font(.title3.bold())
                Spacer(minLength: 0)
                if canSpeak, guide.isOn, !conversation.isRecording {
                    Button(action: repeatInstructions) { Image(systemName: "gobackward").frame(width: 44, height: 44) }
                        .accessibilityLabel("Repeat the instructions")
                }
            }
            if !help.isEmpty { Text(help).font(.subheadline).foregroundStyle(.white.opacity(0.8)).lineLimit(3) }
        }
        .foregroundStyle(.white)
        .padding(.horizontal)
        .padding(.bottom, 10)
        .animation(.default, value: saved)
    }
}

struct CameraContent: View {
    let phase: CameraModel.Phase
    let session: AVCaptureSession
    var demoPhoto: URL?
    @Environment(\.openURL) private var openURL

    var body: some View {
        Group {
            switch phase {
            case .starting: ProgressView()
            case .ready:
                if let demoPhoto, let image = UIImage(contentsOfFile: demoPhoto.path) {
                    Image(uiImage: image).resizable().scaledToFit()
                } else {
                    CameraPreview(session: session)
                }
            case .unavailable: ContentUnavailableView("No camera here", systemImage: "camera.slash", description: Text("Choose a photo from the library instead."))
            case .denied:
                ContentUnavailableView {
                    Label("The camera is turned off", systemImage: "camera.slash")
                } description: {
                    Text("Allow camera access in Settings, or choose a photo from the library.")
                } actions: {
                    Button("Open Settings") { if let url = URL(string: UIApplication.openSettingsURLString) { openURL(url) } }
                }
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }
}

struct CameraControls: View {
    let canShoot: Bool
    @Binding var isFlashOn: Bool
    @Binding var pickedItem: PhotosPickerItem?
    let shoot: () -> Void

    var body: some View {
        HStack {
            PhotosPicker(selection: $pickedItem, matching: .images) { Image(systemName: "photo.on.rectangle").frame(width: 60, height: 60) }
                .accessibilityLabel("Choose from library")
            Spacer()
            Button(action: shoot) {
                Circle().fill(.white).frame(width: 68, height: 68).padding(5).overlay(Circle().stroke(.white, lineWidth: 4))
            }
            .opacity(canShoot ? 1 : 0.4)
            .disabled(!canShoot)
            .accessibilityLabel("Take photo")
            Spacer()
            Button { isFlashOn.toggle() } label: { Image(systemName: isFlashOn ? "bolt.fill" : "bolt.slash").frame(width: 60, height: 60) }
                .accessibilityLabel("Flash")
                .accessibilityValue(isFlashOn ? "On" : "Off")
        }
        .font(.title2)
        .foregroundStyle(.white)
        .padding()
    }
}

struct PhotoReview: View {
    let photo: PreparedPhoto
    let retake: () -> Void
    let use: () -> Void

    private var warning: LocalizedStringKey? {
        switch photo.issue {
        case .blurry: "This looks blurry. Can you read all labels and numbers?"
        case .tooDark: "This is very dark. Try it with the flash."
        case .tooBright: "This is very bright. Try another angle or turn off the flash."
        case nil: nil
        }
    }

    var body: some View {
        VStack(spacing: 14) {
            if let image = UIImage(data: photo.jpeg) {
                Image(uiImage: image).resizable().scaledToFit().frame(maxHeight: .infinity).accessibilityLabel("Your photo")
            }
            if let warning {
                Label(warning, systemImage: "exclamationmark.triangle.fill")
                    .font(.headline)
                    .foregroundStyle(.attention)
                    .frame(maxWidth: .infinity, alignment: .leading)
            }
            if photo.issue == nil {
                Button("Use photo", action: use).buttonStyle(.primary)
                Button("Retake", action: retake).frame(minHeight: 44)
            } else {
                Button("Retake", action: retake).buttonStyle(.primary)
                Button("Use it anyway", action: use).frame(minHeight: 44)
            }
        }
        .foregroundStyle(.white)
        .padding()
    }
}
