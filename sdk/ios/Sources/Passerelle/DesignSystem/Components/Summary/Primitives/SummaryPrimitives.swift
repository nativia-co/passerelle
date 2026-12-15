import SwiftUI

struct SummaryRowPrimitive: View {
    let label: String
    let value: String
    let labelToken: PasTypeToken
    let valueToken: PasTypeToken
    let labelColor: Color
    let valueColor: Color
    let vertical: CGFloat

    var body: some View {
        HStack {
            Text(label).pasType(labelToken).foregroundStyle(labelColor)
            Spacer(minLength: 8)
            Text(value).pasType(valueToken).foregroundStyle(valueColor).multilineTextAlignment(.trailing)
        }
        .padding(.vertical, vertical)
        .accessibilityElement(children: .combine)
    }
}

struct HairlinePrimitive: View {
    let color: Color
    let thickness: CGFloat

    var body: some View { color.frame(height: thickness).frame(maxWidth: .infinity) }
}
