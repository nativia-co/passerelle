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
