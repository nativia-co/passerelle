/// How a value reads: a word in bold, or a number in mono.
public enum PasSummaryValue: Sendable, Equatable { case strong, number }

public struct SummaryRowUiModel: Sendable, Equatable {
    public var label: String
    public var value: String
    public var style: PasSummaryValue

    public init(label: String, value: String, style: PasSummaryValue = .strong) {
        self.label = label
        self.value = value
        self.style = style
    }
}

/// A short receipt: rows of label and value between two hairlines.
public enum SummaryUiModel: Sendable, Equatable {
    case receipt([SummaryRowUiModel])
}
