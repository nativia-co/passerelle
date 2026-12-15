import SwiftUI

extension PasFieldState {
    /// Cobalt on focus, red on error.
    func labelColor(_ c: PasserelleColors) -> Color {
        switch self {
        case .idle: c.text
        case .focused: c.focus
        case .error: c.danger
        }
    }
}

struct LabelField: View {
    let text: String
    let state: PasFieldState
    @PasColors private var colors

    var body: some View {
        LabelPrimitive(text: text, token: PasTypeTokens.label, color: state.labelColor(colors), gap: PasSpace.s4)
    }
}
