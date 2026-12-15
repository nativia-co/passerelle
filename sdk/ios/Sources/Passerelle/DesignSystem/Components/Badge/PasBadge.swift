import SwiftUI

/// A short status in a tinted badge.
public struct PasBadge: View {
    private let model: BadgeUiModel

    public init(_ model: BadgeUiModel) { self.model = model }

    public var body: some View {
        switch model {
        case let .text(text, tone): BadgeText(text: text, tone: tone)
        }
    }
}

#if DEBUG
#Preview("Light") {
    VStack { PasBadge(.text("Expire dans 3:57")); PasBadge(.text("Payé", tone: .success)); PasBadge(.text("Échec", tone: .danger)) }
        .padding()
}

#Preview("Dark") {
    VStack { PasBadge(.text("Expire dans 3:57")); PasBadge(.text("Payé", tone: .success)); PasBadge(.text("Échec", tone: .danger)) }
        .padding()
        .background(PasserelleColors.dark.surface)
        .preferredColorScheme(.dark)
}
#endif
