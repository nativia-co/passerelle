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

#if DEBUG
#Preview("Light") {
    PasSummary(.receipt([.init(label: "Référence", value: "CMD-1042", style: .number), .init(label: "Opérateur", value: "MTN MoMo")]))
        .padding()
}

#Preview("Dark") {
    PasSummary(.receipt([.init(label: "Référence", value: "CMD-1042", style: .number), .init(label: "Opérateur", value: "MTN MoMo")]))
        .padding()
        .background(PasserelleColors.dark.surface)
        .preferredColorScheme(.dark)
}
#endif
