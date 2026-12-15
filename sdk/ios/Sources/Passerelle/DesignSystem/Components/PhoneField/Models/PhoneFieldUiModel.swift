/// A phone number field with its calling code inside the well.
public enum PhoneFieldUiModel: Sendable, Equatable {
    /// `groups` spaces the digits while typing: [1, 2, 2, 2, 2] shows "6 70 00 00 00".
    /// `error` replaces the hint, in red, and the field nudges once.
    case national(
        label: String,
        prefix: String,
        digits: String,
        groups: [Int],
        accessibilityLabel: String,
        hint: String? = nil,
        error: String? = nil,
        enabled: Bool = true
    )
}
