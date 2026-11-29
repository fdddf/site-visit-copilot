import AVFoundation
import Observation
import SwiftUI
import UniformTypeIdentifiers

/// Asks before deleting. Used wherever a file can be deleted.
struct DeleteButton: View {
    @Environment(FieldStore.self) private var store
    let title: LocalizedStringKey
    let assetID: String
    let visitID: String
    var onDeleted: () -> Void = {}
    @State private var isConfirming = false
    @State private var isDeleting = false

    var body: some View {
        Button(role: .destructive) { isConfirming = true } label: {
            Label(isDeleting ? "Deleting…" : title, systemImage: "trash").frame(minHeight: 44)
        }
        .disabled(isDeleting)
        .confirmationDialog("Delete this for good?", isPresented: $isConfirming, titleVisibility: .visible) {
            Button("Delete", role: .destructive) {
                isDeleting = true
                Task {
                    await store.delete(assetID, visitID: visitID)
                    isDeleting = false
                    let isGone = store.visit(visitID)?.assets.contains { $0.id == assetID } != true && !store.captures.contains { $0.id == assetID }
                    if isGone { onDeleted() }
                }
            }
        } message: {
            Text("It's removed from this phone and from the office, together with results that used it.")
        }
    }
}

/// A photo that wasn't taken for a checklist item.
struct PhotoSheet: View {
    @Environment(FieldStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let visitID: String
    let assetID: String
    let canDelete: Bool

    var body: some View {
        NavigationStack {
            VStack(spacing: 16) {
                PhotoThumbnail(visitID: visitID, assetID: assetID).aspectRatio(4 / 3, contentMode: .fit)
                if let message = store.visit(visitID)?.assets.first(where: { $0.id == assetID })?.check?.message, !message.isEmpty {
                    Label(message, systemImage: "exclamationmark.bubble").foregroundStyle(.attention)
                }
                Spacer(minLength: 0)
                if canDelete { DeleteButton(title: "Delete photo", assetID: assetID, visitID: visitID) { dismiss() } }
            }
            .padding()
            .navigationTitle("Photo")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
        }
    }
}

@Observable
final class RecordingPlayer {
    private(set) var isPlaying = false
    private(set) var time: TimeInterval = 0
    private(set) var duration: TimeInterval = 0
    private(set) var problem: String?
    @ObservationIgnored private var player: AVAudioPlayer?
    @ObservationIgnored private var clock: Task<Void, Never>?

    func load(_ data: Data?) {
        do {
            guard let data else { throw URLError(.notConnectedToInternet) }
            let player = try AVAudioPlayer(data: data)
            duration = player.duration
            self.player = player
            problem = nil
        } catch {
            problem = String(localized: "The recording can't be played right now.")
        }
    }
    func toggle() { if isPlaying { pause() } else { play(from: nil) } }
    func play(from start: TimeInterval?) {
        guard let player else { return }
        if let start { player.currentTime = min(start, player.duration) }
        try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
        try? AVAudioSession.sharedInstance().setActive(true)
        isPlaying = player.play()
        clock?.cancel()
        clock = Task {
            while !Task.isCancelled, player.isPlaying {
                time = player.currentTime
                try? await Task.sleep(for: .milliseconds(200))
            }
            if !Task.isCancelled {
                time = player.currentTime
                isPlaying = false
            }
        }
    }
    func pause() {
        clock?.cancel()
        player?.pause()
        isPlaying = false
    }
    /// Doesn't touch the audio session if nothing was played, because a recording may be using it.
    func stop() {
        guard isPlaying else { return }
        pause()
        try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
}

/// The original recording or document, and the text that was made from it.
struct MaterialSheet: View {
    @Environment(FieldStore.self) private var store
    @Environment(ConversationRecorder.self) private var conversation
    @Environment(VoiceGuide.self) private var guide
    @Environment(\.dismiss) private var dismiss
    let visitID: String
    let asset: RemoteAsset
    let canDelete: Bool
    @State private var player = RecordingPlayer()
    @State private var segments: [SpokenSegment]?
    @State private var isLoading = true

    private var isRecording: Bool { asset.kind == .voice || asset.kind == .conversation }
    private var current: RemoteAsset { store.visit(visitID)?.assets.first { $0.id == asset.id } ?? asset }

    var body: some View {
        NavigationStack {
            List {
                if isRecording {
                    Section {
                        HStack(spacing: 16) {
                            Button { guide.stop(); player.toggle() } label: {
                                Image(systemName: player.isPlaying ? "pause.circle.fill" : "play.circle.fill").font(.system(size: 48))
                            }
                            .buttonStyle(.borderless)
                            .disabled(isLoading || player.problem != nil || conversation.isRecording)
                            .accessibilityLabel(player.isPlaying ? "Pause" : "Play")
                            VStack(alignment: .leading, spacing: 4) {
                                ProgressView(value: min(player.time, player.duration), total: max(player.duration, 0.1))
                                Text("\(Duration.seconds(player.time).formatted(.time(pattern: .minuteSecond))) of \(Duration.seconds(player.duration).formatted(.time(pattern: .minuteSecond)))")
                                    .font(.subheadline.monospacedDigit()).foregroundStyle(.secondary)
                            }
                        }
                        if conversation.isRecording { Text("You can play this after the current recording.").foregroundStyle(.secondary) }
                        if let problem = player.problem { Text(problem).foregroundStyle(.attention) }
                    } footer: {
                        Text("The original recording is sent to your office.")
                    }
                } else {
                    Section { PhotoThumbnail(visitID: visitID, assetID: asset.id).aspectRatio(3 / 4, contentMode: .fit).listRowInsets(EdgeInsets()) }
                }
                Section("Text") {
                    if let check = current.check, check.verdict == .retake {
                        Text(check.message).foregroundStyle(.attention)
                    } else if current.isPending {
                        Text(isRecording ? "Turning speech into text…" : "Reading the document…").foregroundStyle(.secondary)
                    } else if let segments {
                        if segments.isEmpty { Text("No text was found").foregroundStyle(.secondary) }
                        ForEach(segments.indices, id: \.self) { index in
                            SegmentRow(segment: segments[index], isConversation: asset.kind == .conversation,
                                       isPlaying: player.isPlaying && index == segments.lastIndex { $0.timeSeconds <= player.time },
                                       play: isRecording && !conversation.isRecording ? { player.play(from: segments[index].timeSeconds) } : nil)
                        }
                    } else {
                        Text(isLoading ? "Loading…" : "The text can't be loaded right now.").foregroundStyle(.secondary)
                    }
                }
                if canDelete { Section { DeleteButton(title: "Delete", assetID: asset.id, visitID: visitID) { dismiss() } } }
            }
            .navigationTitle(asset.kind == .conversation ? "Conversation" : asset.kind == .voice ? "Voice note" : "Document")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
            .task {
                guard isRecording else { return }
                player.load(await store.photoData(visitID: visitID, assetID: asset.id))
                isLoading = false
            }
            .task(id: current.isPending) {
                guard !current.isPending else { return }
                segments = await store.transcript(visitID: visitID, assetID: asset.id)
                if !isRecording { isLoading = false }
            }
            .onDisappear { player.stop() }
        }
    }
}

struct SegmentRow: View {
    let segment: SpokenSegment
    let isConversation: Bool
    let isPlaying: Bool
    let play: (() -> Void)?

    var body: some View {
        Button { play?() } label: {
            VStack(alignment: .leading, spacing: 3) {
                if isConversation {
                    Text("\(segment.name), \(Duration.seconds(segment.timeSeconds).formatted(.time(pattern: .minuteSecond)))")
                        .font(.subheadline.weight(.semibold)).foregroundStyle(.brand)
                }
                Text(segment.text).foregroundStyle(Color.primary).multilineTextAlignment(.leading)
            }
        }
        .disabled(play == nil)
        .listRowBackground(isPlaying ? Color.brand.opacity(0.15) : nil)
        .accessibilityHint(play == nil ? "" : "Plays from here")
    }
}

/// A recording made with another app. It needs everyone's agreement as well.
struct ImportedAudio: Identifiable {
    /// The server's limit.
    static let maximumBytes = 14 * 1024 * 1024
    let id = UUID()
    let data: Data

    init(_ url: URL) throws {
        let hasAccess = url.startAccessingSecurityScopedResource()
        defer { if hasAccess { url.stopAccessingSecurityScopedResource() } }
        let size = try url.resourceValues(forKeys: [.fileSizeKey]).fileSize ?? 0
        guard size <= Self.maximumBytes else { throw APIError(status: 0, message: String(localized: "This recording is too large. The limit is 14 MB.")) }
        data = try Data(contentsOf: url)
    }
}

struct ImportConsentSheet: View {
    @Environment(FieldStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let visitID: String
    let audio: ImportedAudio
    @State private var hasAgreed = false
    @State private var problem: String?

    var body: some View {
        NavigationStack {
            List {
                Section {
                    Toggle("Everyone who can be heard agreed to the recording and to AI turning it into text", isOn: $hasAgreed).frame(minHeight: 48)
                } footer: {
                    Text("Recording a private conversation without agreement can be a criminal offence in Germany. Your confirmation is saved with the time.")
                }
                if let problem { Text(problem).foregroundStyle(.attention) }
            }
            .navigationTitle("Add recording")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } } }
            .safeAreaInset(edge: .bottom) {
                Button("Add recording", systemImage: "square.and.arrow.up") {
                    do {
                        try store.add(audio.data, kind: .conversation, visitID: visitID, consentAt: .now)
                        dismiss()
                    } catch { problem = error.localizedDescription }
                }
                .buttonStyle(.primary)
                .disabled(!hasAgreed)
                .padding()
                .background(.bar)
            }
        }
        .presentationDetents([.medium, .large])
    }
}
