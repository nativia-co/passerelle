import SwiftUI

/// "15 000 FCFA": the figures in Martian Mono, the unit smaller and muted.
public struct PasAmount: View {
    private let model: AmountUiModel

    public init(_ model: AmountUiModel) { self.model = model }

    public var body: some View {
        switch model {
        case let .display(figures, unit, label): AmountDisplay(figures: figures, unit: unit, label: label)
        }
    }
}
