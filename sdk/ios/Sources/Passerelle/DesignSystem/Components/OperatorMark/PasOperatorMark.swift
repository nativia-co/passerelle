import SwiftUI

/// The mark of a mobile money operator.
public struct PasOperatorMark: View {
    private let model: OperatorMarkUiModel

    public init(_ model: OperatorMarkUiModel) { self.model = model }

    public var body: some View {
        switch model {
        case let .logo(brand): OperatorMarkLogo(brand: brand)
        case let .neutral(brand, raised): OperatorMarkNeutral(brand: brand, raised: raised)
        }
    }
}

#if DEBUG
#Preview("Light") {
    HStack { ForEach(PasOperatorBrand.allCases, id: \.self) { PasOperatorMark(.logo($0)) } }
        .padding()
}

#Preview("Dark") {
    HStack { ForEach(PasOperatorBrand.allCases, id: \.self) { PasOperatorMark(.logo($0)) } }
        .padding()
        .background(PasserelleColors.dark.surface)
        .preferredColorScheme(.dark)
}
#endif
