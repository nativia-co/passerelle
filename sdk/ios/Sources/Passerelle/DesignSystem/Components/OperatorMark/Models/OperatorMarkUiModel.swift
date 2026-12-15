/// The mobile money brands the system can draw.
public enum PasOperatorBrand: Sendable, Equatable, CaseIterable { case mtnMomo, orangeMoney, wave, mpesa, airtelMoney, moovMoney }

/// The mark of an operator: its own logo, or Passerelle's neutral mark in its colour.
public enum OperatorMarkUiModel: Sendable, Equatable {
    /// The operator's logo tile (a trademark of its owner, see brand/NOTICE.md). Falls back to
    /// the neutral mark for brands without a logo.
    case logo(PasOperatorBrand)
    /// Passerelle's symbol tinted with the brand colour. `raised` draws it on the surface colour.
    case neutral(PasOperatorBrand, raised: Bool = true)
}
