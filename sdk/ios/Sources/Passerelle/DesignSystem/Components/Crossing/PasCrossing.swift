import SwiftUI

/// Les deux rives as a status, in the one 890 ms motion of the system.
public struct PasCrossing: View {
    private let model: CrossingUiModel

    public init(_ model: CrossingUiModel) { self.model = model }

    public var body: some View {
        switch model {
        case let .status(state, label): CrossingStatus(state: state, label: label)
        }
    }
}

#if DEBUG
#Preview("Light") {
    HStack { ForEach(PasCrossingState.allCases, id: \.self) { PasCrossing(.status($0, accessibilityLabel: "\($0)")) } }
        .padding()
}

#Preview("Dark") {
    HStack { ForEach(PasCrossingState.allCases, id: \.self) { PasCrossing(.status($0, accessibilityLabel: "\($0)")) } }
        .padding()
        .background(PasserelleColors.dark.surface)
        .preferredColorScheme(.dark)
}
#endif
