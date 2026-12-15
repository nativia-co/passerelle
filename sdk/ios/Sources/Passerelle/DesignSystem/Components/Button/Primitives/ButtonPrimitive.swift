import SwiftUI

struct ButtonPrimitive: View {
    let label: String
    let enabled: Bool
    let token: PasTypeToken
    let content: Color
    let background: Color?
    let corners: PasCorners
    let minHeight: CGFloat
    let padding: CGFloat
    let disabledOpacity: Double
    let expand: Bool
    let onTap: () -> Void

    var body: some View {
        Button(action: onTap) {
            Text(label)
                .pasType(token)
                .foregroundStyle(content)
                .multilineTextAlignment(.center)
                .padding(padding)
                .frame(maxWidth: expand ? .infinity : nil, minHeight: minHeight)
                .background(background.map { AnyView(PasCornerShape(corners: corners).fill($0)) } ?? AnyView(EmptyView()))
                .contentShape(PasCornerShape(corners: corners))
        }
        .buttonStyle(UndimmedStyle())
        .disabled(!enabled)
        .compositingGroup()
        .opacity(enabled ? 1 : disabledOpacity)
        .animation(.pasFast, value: enabled)
    }
}

/// The plain style dims a disabled label a second time: the token's opacity is the only dimming.
private struct UndimmedStyle: ButtonStyle {
    func makeBody(configuration: Configuration) -> some View { configuration.label }
}
