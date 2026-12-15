import SwiftUI

struct WellColors {
    let background: Color
    let ring: Color
    let ringWidth: CGFloat
}

extension PasFieldState {
    /// Idle: a tint. Focused: the surface and a cobalt ring. Error: red surface and ring.
    func well(_ c: PasserelleColors) -> WellColors {
        switch self {
        case .idle: WellColors(background: c.well, ring: c.focus.opacity(0), ringWidth: PasSize.ringFocus)
        case .focused: WellColors(background: c.surface, ring: c.focus, ringWidth: PasSize.ringFocus)
        case .error: WellColors(background: c.dangerSurface, ring: c.danger, ringWidth: PasSize.ringError)
        }
    }
}
