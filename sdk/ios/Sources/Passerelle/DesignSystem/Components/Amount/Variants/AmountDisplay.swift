import SwiftUI

struct AmountDisplay: View {
    let figures: String
    let unit: String
    let label: String
    @PasColors private var colors

    var body: some View {
        AmountPrimitive(
            figures: figures,
            unit: unit,
            label: label,
            figuresToken: PasTypeTokens.amount,
            unitToken: PasTypeTokens.lead.weight(PasTypeTokens.field.weight),
            figuresColor: colors.text,
            unitColor: colors.textMuted,
            gap: PasSpace.s4,
            unitLift: PasSize.unitGap
        )
    }
}
