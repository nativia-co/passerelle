public enum PasBadgeTone: Sendable, Equatable { case pending, success, danger }

/// A short status in a tinted badge, e.g. a countdown.
public enum BadgeUiModel: Sendable, Equatable {
    case text(String, tone: PasBadgeTone = .pending)
}
