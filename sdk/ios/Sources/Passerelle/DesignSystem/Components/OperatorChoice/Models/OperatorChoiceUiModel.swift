/// One operator the customer can pick.
public struct OperatorOptionUiModel: Sendable, Equatable {
    public var label: String
    public var mark: OperatorMarkUiModel

    public init(label: String, mark: OperatorMarkUiModel) {
        self.label = label
        self.mark = mark
    }
}

/// The operators, two per row; the chosen one carries a cobalt ring.
public enum OperatorChoiceUiModel: Sendable, Equatable {
    case grid(options: [OperatorOptionUiModel], selectedIndex: Int? = nil, enabled: Bool = true)
}
