/// Where the crossing stands. Waiting: the minor bank breathes. Joined: green. Parted: red, the
/// banks apart. Faded: grey.
public enum PasCrossingState: Sendable, Equatable, CaseIterable { case waiting, joined, parted, faded }

/// The Passerelle symbol as a status.
public enum CrossingUiModel: Sendable, Equatable {
    case status(PasCrossingState, accessibilityLabel: String)
}
