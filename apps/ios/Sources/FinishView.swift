import AVFoundation
import SwiftUI

/// The moment that prevents a second trip: what is still open while the worker is in the house.
struct FinishView: View {
    @Environment(FieldStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    let visitID: String
    let capture: (CaptureTarget) -> Void
    @State private var isConfirming = false
    @State private var hasRequestedCheck = false

    var body: some View {
        NavigationStack {
            if let visit = store.visit(visitID) {
                let waiting = store.waitingCount(for: visitID)
                let canCheck = store.isOnline && !store.isSignedOut && waiting == 0
                // Photo steps and transcription change the evidence, so wait for them before starting a check.
                let isReady = canCheck && !visit.assets.contains { $0.kind == .voice && $0.transcript == nil }
                List {
                    if !canCheck {
                        OfflineNotice(waiting: waiting, isOnline: store.isOnline)
                    } else if visit.check.failed && !visit.check.running {
                        Section {
                            Label("The check didn't finish, so this list may not be complete.", systemImage: "exclamationmark.triangle").foregroundStyle(.attention)
                            Button("Check again") { Task { await store.startCheck(visitID) } }
                        }
                    } else if visit.check.running || !visit.check.current {
                        CheckingNotice(progress: visit.check.progress)
                    } else if visit.check.steps.isEmpty {
                        ContentUnavailableView("Everything is covered", systemImage: "checkmark.seal.fill", description: Text("You can finish this visit."))
                            .foregroundStyle(.brand)
                    }
                    if canCheck, visit.check.current, !visit.check.steps.isEmpty {
                        StepsSection(steps: visit.check.steps, shots: visit.shots) { target in
                            capture(target)
                            dismiss()
                        }
                        ReadAloudButton(visitID: visitID)
                    }
                }
                .navigationTitle("Before you leave")
                .navigationBarTitleDisplayMode(.inline)
                .toolbar { ToolbarItem(placement: .cancellationAction) { Button("Close") { dismiss() } } }
                .safeAreaInset(edge: .bottom) {
                    Button(canCheck ? "Finish visit" : "Finish and send later") {
                        if canCheck, visit.check.current, !visit.check.failed, visit.check.steps.isEmpty { finish() } else { isConfirming = true }
                    }
                    .buttonStyle(.primary)
                    .padding()
                    .background(.bar)
                }
                .confirmationDialog(warning(visit, canCheck: canCheck), isPresented: $isConfirming, titleVisibility: .visible) {
                    Button("Finish anyway") { finish() }
                }
                .task(id: isReady) {
                    guard isReady, !hasRequestedCheck else { return }
                    hasRequestedCheck = true
                    await store.refresh(visitID)
                    if let now = store.visit(visitID), !now.check.current, !now.check.running, !now.assets.isEmpty { await store.startCheck(visitID) }
                }
                .task {
                    // Polls while the sheet is open, because the visit screen behind it may be paused.
                    while !Task.isCancelled {
                        try? await Task.sleep(for: .seconds(3))
                        if let now = store.visit(visitID), now.check.running || !now.check.current { await store.refresh(visitID) }
                    }
                }
            }
        }
    }

    private func warning(_ visit: Visit, canCheck: Bool) -> LocalizedStringKey {
        if !canCheck { return "The visit hasn't been checked. If something is missing, you may have to come back." }
        if visit.check.failed || !visit.check.current { return "The check isn't complete. If something is missing, you may have to come back." }
        return "\(visit.check.steps.count) points are still open. You may have to come back for them."
    }
    private func finish() {
        Task { await store.finish(visitID) }
        dismiss()
    }
}

struct OfflineNotice: View {
    let waiting: Int
    let isOnline: Bool

    var body: some View {
        Section {
            Label(isOnline ? "Sending \(waiting) files first" : "You're offline", systemImage: isOnline ? "arrow.up.circle" : "icloud.slash").font(.headline)
            Text(isOnline
                 ? "The check starts when they have all arrived."
                 : "The check needs a connection. You can finish now: everything is saved here and sent automatically later.")
                .foregroundStyle(.secondary)
        }
    }
}

struct CheckingNotice: View {
    let progress: String

    var body: some View {
        Section {
            HStack(spacing: 14) {
                ProgressView()
                VStack(alignment: .leading) {
                    Text("Comparing photos and conversations").font(.headline)
                    Text(progress.isEmpty ? String(localized: "This usually takes less than a minute") : progress).foregroundStyle(.secondary)
                }
            }
            .padding(.vertical, 6)
        }
    }
}

struct StepsSection: View {
    let steps: [Check.Step]
    let shots: [Shot]
    let capture: (CaptureTarget) -> Void

    private var photos: [Check.Step] { steps.filter { $0.kind == .photo } }
    private var questions: [Check.Step] { steps.filter { $0.kind == .question } }

    var body: some View {
        if !photos.isEmpty {
            Section("Take these photos") {
                ForEach(photos) { step in
                    Button {
                        capture(CaptureTarget(shotID: step.id, taskID: nil, title: step.title, help: shots.first { $0.id == step.id }?.help ?? ""))
                    } label: {
                        StepRow(title: step.title, detail: step.detail, systemImage: step.retake ? "arrow.counterclockwise" : "camera.fill")
                    }
                }
            }
        }
        if !questions.isEmpty {
            Section {
                ForEach(questions) { StepRow(title: $0.title, detail: $0.detail, systemImage: "bubble.left.fill") }
            } header: {
                Text("Ask the customer")
            } footer: {
                Text("Close this screen and record the answers as a voice note.")
            }
        }
    }
}

struct StepRow: View {
    let title: String
    let detail: String
    let systemImage: String

    var body: some View {
        HStack(alignment: .top, spacing: 12) {
            Image(systemName: systemImage).foregroundStyle(.attention).frame(width: 28)
            VStack(alignment: .leading, spacing: 3) {
                Text(title).font(.headline).foregroundStyle(Color.primary)
                if !detail.isEmpty { Text(detail).font(.subheadline).foregroundStyle(Color.secondary) }
            }
        }
        .multilineTextAlignment(.leading)
        .padding(.vertical, 4)
    }
}

struct ReadAloudButton: View {
    @Environment(FieldStore.self) private var store
    let visitID: String
    @State private var player: AVAudioPlayer?
    @State private var isLoading = false

    var body: some View {
        Button(isLoading ? "Preparing…" : "Read the list aloud", systemImage: "speaker.wave.2") {
            Task {
                isLoading = true
                defer { isLoading = false }
                guard let data = await store.spokenSteps(visitID) else { return }
                try? AVAudioSession.sharedInstance().setCategory(.playback, mode: .spokenAudio)
                try? AVAudioSession.sharedInstance().setActive(true)
                player = try? AVAudioPlayer(data: data)
                player?.play()
            }
        }
        .disabled(isLoading)
    }
}
