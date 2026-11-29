import SwiftUI

extension Color {
    static let brand = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 0.36, green: 0.78, blue: 0.67, alpha: 1) : UIColor(red: 0.05, green: 0.39, blue: 0.33, alpha: 1) })
    static let attention = Color(uiColor: UIColor { $0.userInterfaceStyle == .dark ? UIColor(red: 1, green: 0.68, blue: 0.36, alpha: 1) : UIColor(red: 0.70, green: 0.33, blue: 0.02, alpha: 1) })
}

extension ShapeStyle where Self == Color {
    static var brand: Color { Color.brand }
    static var attention: Color { Color.attention }
}

/// The main action of a screen. Large enough to hit with work gloves on.
struct PrimaryButtonStyle: ButtonStyle {
    @Environment(\.isEnabled) private var isEnabled
    @Environment(\.colorScheme) private var colorScheme

    func makeBody(configuration: Configuration) -> some View {
        configuration.label
            .font(.headline)
            .frame(maxWidth: .infinity, minHeight: 56)
            .foregroundStyle(colorScheme == .dark ? Color.black : Color.white)
            .background(Color.brand, in: .rect(cornerRadius: 16))
            .opacity(isEnabled ? (configuration.isPressed ? 0.8 : 1) : 0.4)
    }
}

extension ButtonStyle where Self == PrimaryButtonStyle {
    static var primary: PrimaryButtonStyle { PrimaryButtonStyle() }
}

extension Capture.Kind {
    var title: LocalizedStringKey {
        switch self {
        case .photo: "Photo"
        case .voice: "Voice note"
        case .conversation: "Conversation"
        case .document: "Document"
        case .other: "File"
        }
    }
    var symbol: String {
        switch self {
        case .photo: "photo"
        case .voice: "waveform"
        case .conversation: "person.2.wave.2"
        case .document: "doc.text"
        case .other: "doc"
        }
    }
}

extension Visit.Status {
    var title: LocalizedStringKey {
        switch self {
        case .scheduled: "Planned"
        case .in_progress: "In progress"
        case .submitted: "Being checked"
        case .in_review: "With the office"
        case .needs_field: "Needs more"
        case .approved: "Approved"
        }
    }
    var color: Color {
        switch self {
        case .needs_field: .attention
        case .in_progress: .brand
        default: .secondary
        }
    }
}
