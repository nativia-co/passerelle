import SwiftUI

extension PasTextStyle {
    var token: PasTypeToken {
        switch self {
        case .caption: PasTypeTokens.caption
        case .label: PasTypeTokens.label
        case .body: PasTypeTokens.body
        case .field: PasTypeTokens.field
        case .lead: PasTypeTokens.lead
        case .leadStrong: PasTypeTokens.lead.weight(PasTypeTokens.title.weight)
        case .title: PasTypeTokens.title
        case .button: PasTypeTokens.button
        case .mono: PasTypeTokens.mono
        case .monoSmall: PasTypeTokens.monoSmall
        }
    }
}

extension PasTextTone {
    func color(_ c: PasserelleColors) -> Color {
        switch self {
        case .normal: c.text
        case .muted: c.textMuted
        case .danger: c.danger
        case .pending: c.pending
        }
    }
}
