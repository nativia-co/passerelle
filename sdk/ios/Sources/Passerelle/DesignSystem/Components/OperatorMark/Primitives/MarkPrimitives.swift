import SwiftUI

/// The golden rectangle of the symbol: 100 x 61.8.
let rivesRatio: CGFloat = 100 / 61.8

/// One bank of Les deux rives: a quarter disc. Major: centre bottom left, radius 61.8, facing up
/// and right. Minor: centre bottom right, radius 38.2, facing up and left, moved by `shift`.
struct RivesBank: Shape {
    let major: Bool
    var shift: CGFloat

    var animatableData: CGFloat {
        get { shift }
        set { shift = newValue }
    }

    func path(in rect: CGRect) -> Path {
        let u = rect.width / 100
        let base = rect.minY + 61.8 * u
        var p = Path()
        if major {
            let c = CGPoint(x: rect.minX, y: base)
            p.move(to: c)
            p.addArc(center: c, radius: 61.8 * u, startAngle: .degrees(-90), endAngle: .degrees(0), clockwise: false)
        } else {
            let c = CGPoint(x: rect.minX + (100 + shift * 8) * u, y: base)
            p.move(to: c)
            p.addArc(center: c, radius: 38.2 * u, startAngle: .degrees(180), endAngle: .degrees(270), clockwise: false)
        }
        p.closeSubpath()
        return p
    }
}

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
                RivesBank(major: true, shift: 0).fill(color)
                RivesBank(major: false, shift: 0).fill(color)
            }
            .frame(width: width, height: width / rivesRatio)
        }
        .frame(width: size, height: size)
        .accessibilityHidden(true)
    }
}
