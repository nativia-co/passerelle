import SwiftUI

struct LabelPrimitive: View {
    let text: String
    let token: PasTypeToken
    let color: Color
    let gap: CGFloat

    var body: some View {
        Text(text)
            .pasType(token)
            .foregroundStyle(color)
            .padding(.bottom, gap)
            .frame(maxWidth: .infinity, alignment: .leading)
            .animation(.pasFast, value: color)
    }
}
