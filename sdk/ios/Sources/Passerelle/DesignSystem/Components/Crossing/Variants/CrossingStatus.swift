import SwiftUI

extension PasCrossingState {
    /// Waiting: slate, the minor bank faint. Joined: green. Parted: red, apart. Faded: grey.
    func resolve(_ c: PasserelleColors) -> (major: Color, minor: Color, shift: CGFloat) {
        switch self {
        case .waiting: (c.pending, c.pending.opacity(PasAlpha.crossingWaiting), 0)
        case .joined: (c.success, c.success, 0)
        case .parted: (c.danger, c.danger.opacity(PasAlpha.crossingParted), 1)
        case .faded: (c.lineStrong, c.lineStrong, 0)
        }
    }
}

struct CrossingStatus: View {
    let state: PasCrossingState
    let label: String
    @PasColors private var colors

    var body: some View {
        let r = state.resolve(colors)
        CrossingPrimitive(
            major: r.major,
            minor: r.minor,
            shift: r.shift,
            breathing: state == .waiting,
            breatheLow: PasAlpha.breatheLow,
            width: PasSize.crossing,
            change: PasDuration.crossing,
            breathe: PasDuration.breathe,
            label: label
        )
    }
}
