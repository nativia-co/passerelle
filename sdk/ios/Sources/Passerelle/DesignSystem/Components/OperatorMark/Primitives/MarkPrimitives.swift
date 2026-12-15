import SwiftUI

/// The golden rectangle of the symbol: 100 x 61.8.
let rivesRatio: CGFloat = 100 / 61.8

/// An image tile clipped to its corners, with an optional hairline.
struct LogoTilePrimitive: View {
    let image: Image
    let size: CGFloat
    let corners: PasCorners?
    let border: Color?

    var body: some View {
        let shape = PasCornerShape(corners: corners ?? PasCorners(topLeading: 0, topTrailing: 0, bottomTrailing: 0, bottomLeading: 0))
        image
            .resizable()
            .interpolation(.medium)
            .frame(width: size, height: size)
            .clipShape(shape)
            .overlay(border.map { AnyView(shape.stroke($0, lineWidth: 1)) } ?? AnyView(EmptyView()))
            .accessibilityHidden(true)
    }
}

/// The symbol in one colour on a tile.
struct SymbolTilePrimitive: View {
    let color: Color
    let tile: Color
    let size: CGFloat
    let corners: PasCorners

    var body: some View {
        let width = size * 0.618
        ZStack {
            PasCornerShape(corners: corners).fill(tile)
            ZStack {
                PasRivesBank(major: true, shift: 0).fill(color)
                PasRivesBank(major: false, shift: 0).fill(color)
            }
            .frame(width: width, height: width / rivesRatio)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
