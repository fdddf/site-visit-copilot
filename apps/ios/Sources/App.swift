import SwiftUI
import UIKit

final class AppDelegate: NSObject, UIApplicationDelegate {
    /// iOS wakes the app to report finished background uploads.
    func application(_ application: UIApplication, handleEventsForBackgroundURLSession identifier: String, completionHandler: @escaping () -> Void) {
        guard identifier == Uploader.sessionID else { return completionHandler() }
        Uploader.shared.backgroundCompletion = completionHandler
        Task { _ = await Uploader.shared.activeIDs() } // reconnects the session
    }
}

@main
struct SiteVisitApp: App {
    @UIApplicationDelegateAdaptor private var delegate: AppDelegate
    @State private var store: FieldStore?
    @State private var guide = VoiceGuide()
    @State private var conversation = ConversationRecorder()

    init() {
        // Created at launch, not with the first view: iOS can start the app in the background without any view.
        let store = (try? LocalFiles()).map { FieldStore(files: $0) }
        store?.start()
        _store = State(initialValue: store)
    }

    var body: some Scene {
        WindowGroup {
            if let store {
                RootView().environment(store).environment(guide).environment(conversation)
            } else {
                ContentUnavailableView("Storage isn't available", systemImage: "externaldrive.badge.xmark",
                                       description: Text("Free up some space on this phone and open the app again."))
            }
        }
    }
}

struct RootView: View {
    @Environment(FieldStore.self) private var store
    @Environment(\.scenePhase) private var scenePhase
    @State private var link: PairingLink?
    @State private var hasBadLink = false

    var body: some View {
        @Bindable var store = store
        Group {
            if store.connection == nil { WelcomeView() } else { VisitListView() }
        }
        .tint(.brand)
        .onOpenURL { url in
            link = PairingLink(url)
            hasBadLink = link == nil
        }
        .sheet(item: $link) { PairingView(server: $0.server.absoluteString, code: $0.entryCode) }
        .alert("This code can't be used", isPresented: $hasBadLink) {} message: {
            Text("Ask your office to show a new QR code.")
        }
        .alert("Something needs your attention", isPresented: Binding(get: { store.message != nil }, set: { if !$0 { store.message = nil } })) {} message: {
            Text(store.message ?? "")
        }
        .task(id: scenePhase) {
            guard scenePhase == .active else { return }
            while !Task.isCancelled {
                await store.refresh()
                try? await Task.sleep(for: .seconds(20))
            }
        }
    }
}
