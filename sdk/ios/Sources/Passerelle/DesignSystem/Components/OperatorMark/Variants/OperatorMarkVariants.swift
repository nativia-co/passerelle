import SwiftUI

extension PasOperatorBrand {
    var color: Color {
        switch self {
        case .mtnMomo: PasOperatorColors.mtnMomo
        case .orangeMoney: PasOperatorColors.orangeMoney
        case .wave: PasOperatorColors.wave
        case .mpesa: PasOperatorColors.mpesa
        case .airtelMoney: PasOperatorColors.airtelMoney
        case .moovMoney: PasOperatorColors.moovMoney
        }
    }

    /// The logo tile shipped for this brand, if any.
    var logoResource: String? {
        switch self {
        case .mtnMomo: "logo_mtn_momo"
        case .orangeMoney: "logo_orange_money"
        case .wave: "logo_wave"
        case .mpesa: "logo_mpesa"
        case .airtelMoney: "logo_airtel_money"
        case .moovMoney: nil
        }
    }

    /// Orange's logo is a square by rule and Wave's icon carries its own corners.
    var logoCorners: PasCorners? { self == .orangeMoney || self == .wave ? nil : PasShapes.badge }

    /// M-Pesa's tile is white: it needs a hairline to read on a white surface.
    var logoNeedsBorder: Bool { self == .mpesa }
}

struct OperatorMarkNeutral: View {
    let brand: PasOperatorBrand
    let raised: Bool
    @PasColors private var colors

    var body: some View {
        SymbolTilePrimitive(color: brand.color, tile: raised ? colors.surface : colors.well, size: PasSize.logo, corners: PasShapes.badge)
    }
}

struct OperatorMarkLogo: View {
    let brand: PasOperatorBrand
    @PasColors private var colors

    var body: some View {
        if let name = brand.logoResource, let image = PasImages.image(name) {
            LogoTilePrimitive(image: image, size: PasSize.logo, corners: brand.logoCorners, border: brand.logoNeedsBorder ? colors.line : nil)
        } else {
            OperatorMarkNeutral(brand: brand, raised: true)
        }
    }
}
