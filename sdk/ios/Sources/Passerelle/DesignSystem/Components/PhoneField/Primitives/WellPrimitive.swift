import SwiftUI

/// Spaces digits by groups: "670000000" with [1, 2, 2, 2, 2] is "6 70 00 00 00".
enum DigitGroups {
    static func format(_ digits: String, _ groups: [Int]) -> String {
        var out = ""
        var rest = Substring(digits)
        for g in groups where !rest.isEmpty {
            if !out.isEmpty { out += " " }
            out += rest.prefix(g)
            rest = rest.dropFirst(g)
        }
        return out + rest
    }
}

/// A soft well. Background and ring animate between states; `nudges` shakes it once each time it grows.
struct WellPrimitive<Content: View>: View {
    let background: Color
    let ring: Color
    let ringWidth: CGFloat
    let corners: PasCorners
    let minHeight: CGFloat
    let padding: CGFloat
    let nudges: Int
    let nudgeDistance: CGFloat
    @ViewBuilder let content: Content

    var body: some View {
        HStack(spacing: 0) { content }
            .padding(.horizontal, padding)
            .frame(maxWidth: .infinity, minHeight: minHeight, alignment: .leading)
            .background(PasCornerShape(corners: corners).fill(background))
            .overlay(PasCornerShape(corners: corners).inset(ringWidth / 2).stroke(ring, lineWidth: ringWidth))
            .modifier(Nudge(distance: nudgeDistance, count: CGFloat(nudges)))
            .animation(.pasFast, value: background)
            .animation(.pasFast, value: ring)
            .animation(.linear(duration: PasDuration.stepIn), value: nudges)
    }
}

extension PasCornerShape: InsettableShape {
    func inset(by amount: CGFloat) -> PasCornerShape {
        PasCornerShape(corners: PasCorners(
            topLeading: max(0, corners.topLeading - amount),
            topTrailing: max(0, corners.topTrailing - amount),
            bottomTrailing: max(0, corners.bottomTrailing - amount),
            bottomLeading: max(0, corners.bottomLeading - amount)
        ))
    }

    func inset(_ amount: CGFloat) -> some Shape { InsetCornerShape(base: self, amount: amount) }
}

private struct InsetCornerShape: Shape {
    let base: PasCornerShape
    let amount: CGFloat
    func path(in rect: CGRect) -> Path { base.inset(by: amount).path(in: rect.insetBy(dx: amount, dy: amount)) }
}

/// -1, 1, -1/3, 0 of the distance for each unit of `count`.
private struct Nudge: GeometryEffect {
    let distance: CGFloat
    var count: CGFloat
    var animatableData: CGFloat {
        get { count }
        set { count = newValue }
    }

    func effectValue(size: CGSize) -> ProjectionTransform {
        let t = count - count.rounded(.down)
        let points: [CGFloat] = [0, -1, 1, -1.0 / 3, 0]
        let i = min(3, Int(t * 4))
        let local = t * 4 - CGFloat(i)
        let x = (points[i] + (points[i + 1] - points[i]) * local) * distance
        return ProjectionTransform(CGAffineTransform(translationX: x, y: 0))
    }
}
