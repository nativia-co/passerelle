import SwiftUI

/// The label above a field or a group of choices.
public struct PasLabel: View {
    private let model: LabelUiModel

    public init(_ model: LabelUiModel) { self.model = model }

    public var body: some View {
        switch model {
        case let .field(text, state): LabelField(text: text, state: state)
        }
    }
}

#if DEBUG
#Preview("Light") {
    VStack(alignment: .leading) { PasLabel(.field("Numéro mobile money")); PasLabel(.field("Numéro", state: .focused)); PasLabel(.field("Numéro", state: .error)) }
        .padding()
}

#Preview("Dark") {
    VStack(alignment: .leading) { PasLabel(.field("Numéro mobile money")); PasLabel(.field("Numéro", state: .focused)); PasLabel(.field("Numéro", state: .error)) }
        .padding()
        .background(PasserelleColors.dark.surface)
        .preferredColorScheme(.dark)
}
#endif
