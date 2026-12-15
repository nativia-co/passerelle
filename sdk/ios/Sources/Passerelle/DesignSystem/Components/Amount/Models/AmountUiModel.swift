/// An amount: the figures already formatted ("15 000"), the unit beside them ("FCFA").
public enum AmountUiModel: Sendable, Equatable {
    case display(figures: String, unit: String, accessibilityLabel: String)
}
