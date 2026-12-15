/// A button. Primary: the one main action. Secondary: its mirror. Quiet: text only, for a way out.
public enum ButtonUiModel: Sendable, Equatable {
    case primary(String, enabled: Bool = true)
    case secondary(String, enabled: Bool = true)
    case quiet(String, enabled: Bool = true)

    public var label: String {
        switch self {
        case let .primary(l, _), let .secondary(l, _), let .quiet(l, _): l
        }
    }

    public var isEnabled: Bool {
        switch self {
        case let .primary(_, e), let .secondary(_, e), let .quiet(_, e): e
        }
    }
}
