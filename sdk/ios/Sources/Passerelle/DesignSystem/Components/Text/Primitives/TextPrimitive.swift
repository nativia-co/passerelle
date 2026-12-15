import SwiftUI

struct TextPrimitive: View {
    let text: String
    let token: PasTypeToken
    let color: Color
    let center: Bool
    let heading: Bool
    let announce: Bool

    var body: some View {
        Text(text)
            .pasType(token)
            .foregroundStyle(color)
            .multilineTextAlignment(center ? .center : .leading)
            .frame(maxWidth: center ? .infinity : nil, alignment: center ? .center : .leading)
            .fixedSize(horizontal: false, vertical: true)
            .accessibilityAddTraits(heading ? .isHeader : [])
            .modifier(Announce(enabled: announce, text: text))
    }
}

/// Reads the text aloud when it changes.
private struct Announce: ViewModifier {
    let enabled: Bool
    let text: String

    func body(content: Content) -> some View {
        if enabled {
            content.onChange(of: text) { value in
                #if canImport(UIKit)
                UIAccessibility.post(notification: .announcement, argument: value)
                #endif
            }
        } else {
            content
        }
    }
}
