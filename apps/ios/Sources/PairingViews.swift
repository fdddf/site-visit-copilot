import SwiftUI
import UIKit

struct WelcomeView: View {
    @State private var isEnteringCode = false

    var body: some View {
        VStack(alignment: .leading, spacing: 20) {
            Spacer()
            Image(systemName: "camera.metering.matrix")
                .font(.system(size: 52, weight: .medium))
                .foregroundStyle(.brand)
                .accessibilityHidden(true)
            Text("Get it right on the first visit").font(.largeTitle.bold())
            Text("Ask your office to open Team and show your QR code. Scan it with the iPhone camera to connect this phone.")
                .font(.title3)
                .foregroundStyle(.secondary)
            Spacer()
            Button("Enter the code instead") { isEnteringCode = true }
                .buttonStyle(.primary)
        }
        .padding(24)
        .sheet(isPresented: $isEnteringCode) { PairingView(server: "", code: "") }
    }
}

/// Always shows which server the phone will send customer data to, also after scanning a QR code.
struct PairingView: View {
    @Environment(FieldStore.self) private var store
    @Environment(\.dismiss) private var dismiss
    @State var server: String
    @State var code: String
    @State private var isConnecting = false
    @State private var error: String?

    private var link: PairingLink? {
        guard let url = PairingLink.serverURL(server) else { return nil }
        var parts = URLComponents()
        parts.scheme = "sitevisit"
        parts.host = "pair"
        parts.queryItems = [URLQueryItem(name: "server", value: url.absoluteString), URLQueryItem(name: "code", value: code)]
        return parts.url.flatMap(PairingLink.init)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField("Address, for example visits.company.com", text: $server)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                    TextField("Code", text: $code)
                        .font(.title2.monospaced())
                        .textInputAutocapitalization(.characters)
                } header: {
                    Text("Office")
                } footer: {
                    if let host = link?.server.host() {
                        Text("Photos and recordings from your visits will be sent to \(host). Only continue if this is your company.")
                    } else if !server.isEmpty {
                        Text("Enter a secure address (https) and the code.")
                    } else {
                        Text("After scanning, type the last four characters of the code shown in the office app.")
                    }
                }
                if let error { Text(error).foregroundStyle(.red) }
            }
            .autocorrectionDisabled()
            .navigationTitle("Connect this phone")
            .navigationBarTitleDisplayMode(.inline)
            .toolbar {
                ToolbarItem(placement: .cancellationAction) { Button("Cancel") { dismiss() } }
            }
            .safeAreaInset(edge: .bottom) {
                Button(isConnecting ? "Connecting…" : "Connect") { Task { await connect() } }
                    .buttonStyle(.primary)
                    .disabled(link == nil || PairingLink.normalized(code).count != PairingLink.completeCodeLength || isConnecting)
                    .padding()
            }
        }
    }

    private func connect() async {
        guard let link else { return }
        isConnecting = true
        defer { isConnecting = false }
        do {
            try await store.pair(link, deviceName: UIDevice.current.name)
            dismiss()
        } catch {
            self.error = error.localizedDescription
        }
    }
}
