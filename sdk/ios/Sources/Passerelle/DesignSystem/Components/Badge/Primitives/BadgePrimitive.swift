import SwiftUI

struct BadgePrimitive: View {
    let text: String
    let token: PasTypeToken
    let content: Color
    let background: Color
    let corners: PasCorners
    let horizontal: CGFloat
    let vertical: CGFloat

    var body: some View {
        Text(text)
            .pasType(token)
            .foregroundStyle(content)
            .padding(.horizontal, horizontal)
            .padding(.vertical, vertical)
            .background(PasCornerShape(corners: corners).fill(background))
    }
}
