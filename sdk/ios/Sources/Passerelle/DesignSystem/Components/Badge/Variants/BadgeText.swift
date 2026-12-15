import SwiftUI

extension PasBadgeTone {
    func colors(_ c: PasserelleColors) -> (content: Color, background: Color) {
        switch self {
        case .pending: (c.pending, c.pendingSurface)
        case .success: (c.success, c.successSurface)
        case .danger: (c.danger, c.dangerSurface)
        }
    }
}

struct BadgeText: View {
    let text: String
    let tone: PasBadgeTone
    @PasColors private var colors

    var body: some View {
        let r = tone.colors(colors)
        BadgePrimitive(
            text: text, token: PasTypeTokens.mono, content: r.content, background: r.background,
            corners: PasShapes.badge, horizontal: PasSpace.s5, vertical: PasSpace.s3
        )
    }
}
