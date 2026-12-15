import SwiftUI

/// A short receipt of what happened.
public struct PasSummary: View {
    private let model: SummaryUiModel

    public init(_ model: SummaryUiModel) { self.model = model }

    public var body: some View {
        switch model {
        case let .receipt(rows): SummaryReceipt(rows: rows)
        }
    }
}
