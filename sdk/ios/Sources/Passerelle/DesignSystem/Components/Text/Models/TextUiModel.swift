/// The type styles of the system.
public enum PasTextStyle: Sendable, Equatable { case caption, label, body, field, lead, leadStrong, title, button, mono, monoSmall }

/// What a text means, resolved to a colour by the theme.
public enum PasTextTone: Sendable, Equatable { case normal, muted, danger, pending }

public enum PasTextAlign: Sendable, Equatable { case leading, center }

/// A line or paragraph of text.
public enum TextUiModel: Sendable, Equatable {
    /// `heading`: read as a heading. `announce`: read aloud when it changes. `emphasis`: one weight up.
    case plain(
        String,
        style: PasTextStyle = .body,
        tone: PasTextTone = .normal,
        align: PasTextAlign = .leading,
        heading: Bool = false,
        announce: Bool = false,
        emphasis: Bool = false
    )
}
