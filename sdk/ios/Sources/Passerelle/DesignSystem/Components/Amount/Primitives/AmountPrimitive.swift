import SwiftUI

struct AmountPrimitive: View {
    let figures: String
    let unit: String
    let label: String
    let figuresToken: PasTypeToken
    let unitToken: PasTypeToken
    let figuresColor: Color
    let unitColor: Color
    let gap: CGFloat
    let unitLift: CGFloat

    var body: some View {
        HStack(alignment: .bottom, spacing: gap) {
            Text(figures).pasType(figuresToken).foregroundStyle(figuresColor)
            Text(unit).pasType(unitToken).foregroundStyle(unitColor).padding(.bottom, unitLift)
        }
        .accessibilityElement(children: .ignore)
        .accessibilityLabel(label)
    }
}
