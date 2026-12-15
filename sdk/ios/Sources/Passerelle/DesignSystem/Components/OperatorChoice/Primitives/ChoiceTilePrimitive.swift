import SwiftUI

/// A selectable tile: a leading view, a gap, then the label.
struct ChoiceTilePrimitive<Leading: View>: View {
    let label: String
    let token: PasTypeToken
    let content: Color
    let selected: Bool
    let enabled: Bool
    let background: Color
    let ring: Color
    let ringWidth: CGFloat
    let corners: PasCorners
    let minHeight: CGFloat
    let horizontalPadding: CGFloat
    let verticalPadding: CGFloat
    let gap: CGFloat
    let onTap: () -> Void
    @ViewBuilder let leading: Leading

    var body: some View {
        Button(action: onTap) {
            HStack(spacing: gap) {
                leading
                Text(label).pasType(token).foregroundStyle(content).frame(maxWidth: .infinity, alignment: .leading)
            }
            .padding(.horizontal, horizontalPadding)
            .padding(.vertical, verticalPadding)
            .frame(maxWidth: .infinity, minHeight: minHeight)
            .background(PasCornerShape(corners: corners).fill(background))
            .overlay(PasCornerShape(corners: corners).inset(ringWidth / 2).stroke(ring, lineWidth: ringWidth))
            .contentShape(PasCornerShape(corners: corners))
            .animation(.pasFast, value: selected)
        }
        .buttonStyle(.plain)
        .disabled(!enabled)
        .accessibilityAddTraits(selected ? [.isSelected, .isButton] : .isButton)
    }
}
