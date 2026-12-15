import SwiftUI

/// A phone number field: the calling code inside the well, the digits grouped as people read
/// them. `onValueChange` receives the digits only.
public struct PasPhoneField: View {
    private let model: PhoneFieldUiModel
    private let onValueChange: (String) -> Void
    private let onSubmit: () -> Void

    public init(_ model: PhoneFieldUiModel, onValueChange: @escaping (String) -> Void, onSubmit: @escaping () -> Void = {}) {
        self.model = model
        self.onValueChange = onValueChange
        self.onSubmit = onSubmit
    }

    public var body: some View {
        switch model {
        case let .national(label, prefix, digits, groups, accessibilityLabel, hint, error, enabled):
            PhoneFieldNational(
                label: label, prefix: prefix, digits: digits, groups: groups, accessibilityLabel: accessibilityLabel,
                hint: hint, error: error, enabled: enabled, onValueChange: onValueChange, onSubmit: onSubmit
            )
        }
    }
}
