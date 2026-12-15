import SwiftUI

/// The symbol with resolved colours; colour and position changes animate, the minor bank breathes.
struct CrossingPrimitive: View {
    let major: Color
    let minor: Color
    let shift: CGFloat
    let breathing: Bool
    let breatheLow: Double
    let width: CGFloat
    let change: Double
    let breathe: Double
    let label: String

    @State private var low = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    var body: some View {
        ZStack {
            PasRivesBank(major: true, shift: 0).fill(major)
            PasRivesBank(major: false, shift: shift).fill(minor).opacity(breathing && low ? breatheLow : 1)
        }
        .frame(width: width, height: width / rivesRatio)
        .animation(.timingCurve(0.4, 0, 0.2, 1, duration: change), value: major)
        .animation(.timingCurve(0.4, 0, 0.2, 1, duration: change), value: shift)
        .accessibilityElement()
        .accessibilityLabel(label)
        .accessibilityAddTraits(.isImage)
        .onAppear(perform: startBreathing)
        .onChange(of: breathing) { _ in startBreathing() }
    }

    private func startBreathing() {
        guard breathing, !reduceMotion else {
            low = false
            return
        }
        withAnimation(.timingCurve(0.4, 0, 0.2, 1, duration: breathe).repeatForever(autoreverses: true)) { low = true }
    }
}
