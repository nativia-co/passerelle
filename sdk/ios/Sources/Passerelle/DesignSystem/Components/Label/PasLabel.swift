import SwiftUI

/// The label above a field or a group of choices.
public struct PasLabel: View {
    private let model: LabelUiModel

    public init(_ model: LabelUiModel) { self.model = model }

    public var body: some View {
        switch model {
        case let .field(text, state): LabelField(text: text, state: state)
        }
    }
}
