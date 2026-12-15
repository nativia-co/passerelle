import Foundation

/// A country the sheet offers, with its calling code and the operators that work there.
public struct Country: Sendable, Equatable {
    /// ISO 3166-1 alpha-2, e.g. "CM".
    public var code: String
    public var callingCode: String
    /// Digits of a national number, without the calling code.
    public var nationalLength: Int
    public var operators: [Operator]
    /// Spaces to show while typing, e.g. [1, 2, 2, 2, 2] for "6 70 00 00 00".
    public var groups: [Int]

    public init(code: String, callingCode: String, nationalLength: Int, operators: [Operator], groups: [Int]) {
        self.code = code
        self.callingCode = callingCode
        self.nationalLength = nationalLength
        self.operators = operators
        self.groups = groups
    }

    public static let cameroon = Country(code: "CM", callingCode: "237", nationalLength: 9, operators: [.mtnMomo, .orangeMoney], groups: [1, 2, 2, 2, 2])
    public static let ivoryCoast = Country(
        code: "CI", callingCode: "225", nationalLength: 10, operators: [.orangeMoney, .mtnMomo, .wave, .moovMoney], groups: [2, 2, 2, 2, 2]
    )
    public static let senegal = Country(code: "SN", callingCode: "221", nationalLength: 9, operators: [.orangeMoney, .wave], groups: [2, 3, 2, 2])
    public static let kenya = Country(code: "KE", callingCode: "254", nationalLength: 9, operators: [.mpesa, .airtelMoney], groups: [3, 3, 3])

    public static let all: [Country] = [.cameroon, .ivoryCoast, .senegal, .kenya]
}

public enum Phone {
    /// Keeps the digits a customer typed, dropping a leading 0 trunk prefix the operator does not want.
    public static func digits(_ input: String, country: Country) -> String {
        var d = input.filter(\.isASCIIDigit)
        if d.hasPrefix(country.callingCode) && d.count > country.nationalLength { d.removeFirst(country.callingCode.count) }
        if country.code == "KE" && d.count == 10 && d.hasPrefix("0") { d.removeFirst() }
        return String(d.prefix(country.nationalLength))
    }

    public static func isComplete(_ digits: String, country: Country) -> Bool { digits.count == country.nationalLength }

    /// "+237670000000".
    public static func e164(_ digits: String, country: Country) -> String { "+\(country.callingCode)\(digits)" }

    /// "6 70 00 00 00": the national number grouped the way people read it aloud.
    public static func format(_ digits: String, country: Country) -> String {
        var out = ""
        var rest = Substring(digits)
        for g in country.groups where !rest.isEmpty {
            if !out.isEmpty { out += " " }
            out += rest.prefix(g)
            rest = rest.dropFirst(g)
        }
        return out + rest
    }

    /// Guesses the operator where prefixes are fixed (Cameroon, Côte d'Ivoire), as the server does.
    public static func detectOperator(_ digits: String, country: Country) -> Operator? {
        if country.code == "CM", digits.count >= 3, let p2 = Int(digits.prefix(2)), let p3 = Int(digits.prefix(3)) {
            if p2 == 67 || (650...654).contains(p3) || (680...684).contains(p3) { return .mtnMomo }
            if p2 == 69 || (655...659).contains(p3) || (685...689).contains(p3) { return .orangeMoney }
        }
        if country.code == "CI", digits.count >= 2 {
            switch digits.prefix(2) {
            case "01": return .moovMoney
            case "05": return .mtnMomo
            case "07": return .orangeMoney
            default: return nil
            }
        }
        return nil
    }
}

extension Character {
    var isASCIIDigit: Bool { ("0"..."9").contains(self) }
}
