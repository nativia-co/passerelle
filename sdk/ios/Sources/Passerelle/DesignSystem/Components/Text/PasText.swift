import SwiftUI

/// Text in the system's type scale and tones.
public struct PasText: View {
    private let model: TextUiModel

    public init(_ model: TextUiModel) { self.model = model }

    public var body: some View {
        switch model {
        case let .plain(text, style, tone, align, heading, announce, emphasis):
            TextPlain(text: text, style: style, tone: tone, align: align, heading: heading, announce: announce, emphasis: emphasis)
        }
    }
}

#if DEBUG
#Preview("Light") {
    VStack(alignment: .leading) { PasText(.plain("Paiement reçu", style: .title)); PasText(.plain("Vous pouvez fermer cet écran.", tone: .muted)); PasText(.plain("Erreur", style: .caption, tone: .danger)) }
        .padding()
}

#Preview("Dark") {
    VStack(alignment: .leading) { PasText(.plain("Paiement reçu", style: .title)); PasText(.plain("Vous pouvez fermer cet écran.", tone: .muted)); PasText(.plain("Erreur", style: .caption, tone: .danger)) }
        .padding()
        .background(PasserelleColors.dark.surface)
        .preferredColorScheme(.dark)
}
#endif
