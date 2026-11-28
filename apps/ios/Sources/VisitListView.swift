import SwiftUI

struct VisitListView: View {
    @Environment(FieldStore.self) private var store
    @State private var path: [String] = []

    private var open: [Visit] {
        store.visits.filter(\.status.acceptsCaptures).sorted {
            // Work the office sent back comes first, then by time.
            ($0.status == .needs_field ? 0 : 1, $0.scheduledAt) < ($1.status == .needs_field ? 0 : 1, $1.scheduledAt)
        }
    }
    private var sent: [Visit] { store.visits.filter { !$0.status.acceptsCaptures } }
    private var unassigned: [Capture] {
        let ids = Set(store.visits.map(\.id))
        return store.captures.filter { !ids.contains($0.visitID) && $0.state != .uploaded }
    }

    var body: some View {
        NavigationStack(path: $path) {
            List {
                SyncNotice()
                if !open.isEmpty {
                    Section("To do") {
                        ForEach(open) { visit in
                            NavigationLink(value: visit.id) {
                                VisitRow(customer: visit.customer, address: visit.address, date: visit.scheduledAt, status: visit.status,
                                         progress: VisitProgress(visit: visit, captures: store.captures(for: visit.id)), followUps: visit.tasks.count)
                            }
                        }
                    }
                }
                if !sent.isEmpty {
                    Section("Sent") {
                        ForEach(sent) { visit in
                            NavigationLink(value: visit.id) {
                                VisitRow(customer: visit.customer, address: visit.address, date: visit.scheduledAt, status: visit.status, progress: nil, followUps: 0)
                            }
                        }
                    }
                }
                if !unassigned.isEmpty {
                    Section("Files from visits you no longer have") {
                        ForEach(unassigned) { UnsentCaptureRow(capture: $0) }
                    }
                }
            }
            .overlay {
                if store.visits.isEmpty && unassigned.isEmpty {
                    ContentUnavailableView("No visits yet", systemImage: "calendar", description: Text("Visits your office plans for you appear here."))
                }
            }
            .navigationTitle("Visits")
            .navigationDestination(for: String.self) { VisitView(visitID: $0) }
            .refreshable { await store.refresh() }
        }
    }
}

struct SyncNotice: View {
    @Environment(FieldStore.self) private var store

    var body: some View {
        if let problem = store.storageProblem {
            Label(problem, systemImage: "exclamationmark.triangle.fill").foregroundStyle(.red)
        } else if store.isSignedOut {
            Label("Your office disconnected this phone. Scan a new QR code. Nothing you captured is lost.", systemImage: "link.badge.plus")
                .foregroundStyle(.attention)
        } else if !store.isOnline {
            Label(store.waitingCount == 0 ? "Offline. You can keep working." : "Offline. \(store.waitingCount) files are saved here and will be sent later.", systemImage: "icloud.slash")
        } else if store.waitingCount > 0 {
            Label("Sending \(store.waitingCount) files", systemImage: "arrow.up.circle")
        }
    }
}

struct VisitRow: View {
    let customer: String
    let address: String
    let date: Date
    let status: Visit.Status
    let progress: VisitProgress?
    let followUps: Int

    var body: some View {
        HStack(spacing: 14) {
            VStack(alignment: .leading, spacing: 4) {
                Text(date, format: .dateTime.weekday().day().month().hour().minute())
                    .font(.subheadline)
                    .foregroundStyle(.secondary)
                Text(customer).font(.title3.bold())
                if !address.isEmpty { Text(address).font(.subheadline).foregroundStyle(.secondary).lineLimit(2) }
                if status == .needs_field {
                    Text("\(followUps) to fix").font(.subheadline.bold()).foregroundStyle(.attention)
                } else {
                    Text(status.title).font(.subheadline).foregroundStyle(status.color)
                }
            }
            Spacer(minLength: 0)
            if let progress { ProgressRing(progress: progress).frame(width: 52, height: 52) }
        }
        .padding(.vertical, 6)
    }
}

struct ProgressRing: View {
    let progress: VisitProgress

    var body: some View {
        ZStack {
            Circle().stroke(.quaternary, lineWidth: 5)
            Circle()
                .trim(from: 0, to: progress.fraction)
                .stroke(Color.brand, style: StrokeStyle(lineWidth: 5, lineCap: .round))
                .rotationEffect(.degrees(-90))
            Text("\(progress.done)/\(progress.total)").font(.caption.bold().monospacedDigit()).minimumScaleFactor(0.6)
        }
        .accessibilityElement()
        .accessibilityLabel("\(progress.done) of \(progress.total) required photos done")
    }
}

struct UnsentCaptureRow: View {
    @Environment(FieldStore.self) private var store
    let capture: Capture
    @State private var isConfirming = false

    var body: some View {
        HStack {
            VStack(alignment: .leading, spacing: 2) {
                Label(capture.kind == .photo ? "Photo" : "Voice note", systemImage: capture.kind == .photo ? "photo" : "waveform")
                Text(capture.capturedAt, format: .dateTime.day().month().hour().minute()).font(.footnote).foregroundStyle(.secondary)
                if case .rejected(let reason) = capture.state { Text(reason).font(.footnote).foregroundStyle(.attention) }
            }
            Spacer()
            ShareLink(item: store.fileURL(capture)) { Label("Save a copy", systemImage: "square.and.arrow.up").labelStyle(.iconOnly) }
                .buttonStyle(.borderless)
            Button("Delete", systemImage: "trash", role: .destructive) { isConfirming = true }
                .labelStyle(.iconOnly)
                .buttonStyle(.borderless)
        }
        .confirmationDialog("This file was never sent to your office. Delete it?", isPresented: $isConfirming, titleVisibility: .visible) {
            Button("Delete", role: .destructive) { Task { await store.discard(capture) } }
        }
    }
}
