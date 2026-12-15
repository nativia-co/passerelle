import SwiftUI

/// The system's button. `onTap` fires only while the model is enabled.
public struct PasButton: View {
    private let model: ButtonUiModel
    private let onTap: () -> Void

    public init(_ model: ButtonUiModel, onTap: @escaping () -> Void) {
        self.model = model
        self.onTap = onTap
    }

    public var body: some View {
        switch model {
        case let .primary(label, enabled): ButtonFilled(label: label, enabled: enabled, primary: true, onTap: onTap)
        case let .secondary(label, enabled): ButtonFilled(label: label, enabled: enabled, primary: false, onTap: onTap)
        case let .quiet(label, enabled): ButtonQuiet(label: label, enabled: enabled, onTap: onTap)
        }
    }
}

#if DEBUG
#Preview("Light") {
    VStack { PasButton(.primary("Payer 15 000 FCFA")) {}; PasButton(.primary("Payer", enabled: false)) {}; PasButton(.secondary("Annuler")) {}; PasButton(.quiet("Fermer")) {} }
        .padding()
}

#Preview("Dark") {
    VStack { PasButton(.primary("Payer 15 000 FCFA")) {}; PasButton(.primary("Payer", enabled: false)) {}; PasButton(.secondary("Annuler")) {}; PasButton(.quiet("Fermer")) {} }
        .padding()
        .background(PasserelleColors.dark.surface)
        .preferredColorScheme(.dark)
}
#endif
