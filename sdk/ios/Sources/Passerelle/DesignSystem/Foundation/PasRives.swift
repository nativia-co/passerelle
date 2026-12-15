import SwiftUI

// The symbol's geometry, shared by the operator mark and the crossing.

/// One bank of Les deux rives: a quarter disc. Major: centre bottom left, radius 61.8, facing up
/// and right. Minor: centre bottom right, radius 38.2, facing up and left, moved by `shift`.
struct PasRivesBank: Shape {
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
