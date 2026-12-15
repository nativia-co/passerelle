import SwiftUI

struct TextPlain: View {
    let text: String
    let style: PasTextStyle
    let tone: PasTextTone
    let align: PasTextAlign
    let heading: Bool
    let announce: Bool
    let emphasis: Bool
    @PasColors private var colors

    var body: some View {
        TextPrimitive(
            text: text,
            token: emphasis ? style.token.emphasized : style.token,
            color: tone.color(colors),
            center: align == .center,
            heading: heading,
            announce: announce
        )
    }
}
