import Foundation

/// Minor units per currency (ISO 4217), for the currencies mobile money uses. Others: 2.
private let minorUnitsByCurrency: [String: Int] = [
    "XAF": 0, "XOF": 0, "UGX": 0, "RWF": 0, "GNF": 0, "BIF": 0, "KMF": 0, "DJF": 0,
    "KES": 2, "TZS": 2, "GHS": 2, "NGN": 2, "ZMW": 2, "CDF": 2, "MWK": 2, "ETB": 2,
    "MZN": 2, "EGP": 2, "MAD": 2, "USD": 2, "EUR": 2,
]

public enum Money {
    public static func minorUnits(_ currency: String) -> Int { minorUnitsByCurrency[currency.uppercased()] ?? 2 }

    /// The symbol a customer expects: FCFA for XAF and XOF, the ISO code otherwise.
    public static func currencyLabel(_ currency: String) -> String {
        let c = currency.uppercased()
        return c == "XAF" || c == "XOF" ? "FCFA" : c
    }

    /// "15 000" for 15000 XAF, "1 500,00" for 150000 KES in French, "1,500.00" in English.
    /// Groups use a narrow no-break space in French so the amount never wraps.
    public static func formatAmount(_ amount: Int64, currency: String, french: Bool) -> String {
        let units = minorUnits(currency)
        var divisor: Int64 = 1
        for _ in 0..<units { divisor *= 10 }
        let abs = amount.magnitude
        let whole = String(abs / UInt64(divisor))
        let fraction = abs % UInt64(divisor)
        let group = french ? "\u{202F}" : ","
        var out = ""
        for (i, ch) in whole.enumerated() {
            if i > 0 && (whole.count - i) % 3 == 0 { out += group }
            out.append(ch)
        }
        let sign = amount < 0 ? "-" : ""
        if units == 0 { return sign + out }
        let frac = String(fraction)
        return sign + out + (french ? "," : ".") + String(repeating: "0", count: units - frac.count) + frac
    }
}
