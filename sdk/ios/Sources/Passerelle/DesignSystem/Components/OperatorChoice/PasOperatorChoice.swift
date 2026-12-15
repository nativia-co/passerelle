import SwiftUI

/// The operators to pay with. `onOptionSelected` receives the tapped index.
public struct PasOperatorChoice: View {
    private let model: OperatorChoiceUiModel
    private let onOptionSelected: (Int) -> Void

    public init(_ model: OperatorChoiceUiModel, onOptionSelected: @escaping (Int) -> Void) {
        self.model = model
        self.onOptionSelected = onOptionSelected
    }

    public var body: some View {
        switch model {
        case let .grid(options, selectedIndex, enabled):
            OperatorChoiceGrid(options: options, selectedIndex: selectedIndex, enabled: enabled, onOptionSelected: onOptionSelected)
        }
    }
}

#if DEBUG
#Preview("Light") {
    PasOperatorChoice(.grid(options: [.init(label: "MTN MoMo", mark: .logo(.mtnMomo)), .init(label: "Orange Money", mark: .logo(.orangeMoney)), .init(label: "Wave", mark: .neutral(.wave))], selectedIndex: 0)) { _ in }
        .padding()
}

#Preview("Dark") {
    PasOperatorChoice(.grid(options: [.init(label: "MTN MoMo", mark: .logo(.mtnMomo)), .init(label: "Orange Money", mark: .logo(.orangeMoney)), .init(label: "Wave", mark: .neutral(.wave))], selectedIndex: 0)) { _ in }
        .padding()
        .background(PasserelleColors.dark.surface)
        .preferredColorScheme(.dark)
}
#endif
