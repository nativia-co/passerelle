import SwiftUI

struct SummaryReceipt: View {
    let rows: [SummaryRowUiModel]
    @PasColors private var colors

    var body: some View {
        VStack(spacing: 0) {
            HairlinePrimitive(color: colors.line, thickness: PasSize.divider)
            Spacer().frame(height: PasSpace.s4)
            ForEach(Array(rows.enumerated()), id: \.offset) { _, row in
                SummaryRowPrimitive(
                    label: row.label,
                    value: row.value,
                    labelToken: PasTypeTokens.caption,
                    valueToken: row.style == .number ? PasTypeTokens.monoSmall : PasTypeTokens.caption.weight(PasTypeTokens.button.weight),
                    labelColor: colors.textMuted,
                    valueColor: colors.text,
                    vertical: PasSpace.s3
                )
            }
            Spacer().frame(height: PasSpace.s4)
            HairlinePrimitive(color: colors.line, thickness: PasSize.divider)
        }
    }
}
