/// A field's state, which colours its label and its well.
public enum PasFieldState: Sendable, Equatable { case idle, focused, error }

/// The short label above a field or a group of choices.
public enum LabelUiModel: Sendable, Equatable {
    case field(String, state: PasFieldState = .idle)
}
