import Foundation

/// The mobile money operators Passerelle knows. `rawValue` is the value used by the API.
public enum Operator: String, CaseIterable, Sendable, Codable {
    case mtnMomo = "mtn_momo"
    case orangeMoney = "orange_money"
    case wave
    case mpesa
    case airtelMoney = "airtel_money"
    case moovMoney = "moov_money"

    public var displayName: String {
        switch self {
        case .mtnMomo: "MTN MoMo"
        case .orangeMoney: "Orange Money"
        case .wave: "Wave"
        case .mpesa: "M-Pesa"
        case .airtelMoney: "Airtel Money"
        case .moovMoney: "Moov Money"
        }
    }

    /// The operator's brand colour, used by the neutral mark.
    var color: UInt32 {
        switch self {
        case .mtnMomo: 0xFFCC00
        case .orangeMoney: 0xFF7900
        case .wave: 0x1DC8FF
        case .mpesa: 0x4CAF50
        case .airtelMoney: 0xE40000
        case .moovMoney: 0x0066B3
        }
    }
}

/// Lifecycle of a payment. Only `pending` can still change.
public enum PaymentStatus: String, Sendable, Codable {
    case pending, succeeded, failed, expired

    public var isFinal: Bool { self != .pending }

    public init(from decoder: Decoder) throws {
        let raw = try decoder.singleValueContainer().decode(String.self)
        self = PaymentStatus(rawValue: raw) ?? .pending
    }
}

/// A payment as Passerelle describes it. Amounts are integers in the currency's minor unit
/// (ISO 4217): 15000 XAF is 15 000 FCFA, 50000 KES is 500.00 KES.
public struct Payment: Sendable, Equatable {
    public var id: String
    public var amount: Int64
    public var currency: String
    public var `operator`: Operator?
    /// Masked or full number, as your backend returns it.
    public var phone: String
    public var status: PaymentStatus
    public var failureCode: String?
    public var reference: String?
    /// When the operator needs the customer to open a page or an app (Wave, Orange Money).
    public var redirectURL: URL?
    /// After this instant a pending payment expires.
    public var expiresAt: Date?

    public init(
        id: String, amount: Int64, currency: String, operator: Operator?, phone: String, status: PaymentStatus,
        failureCode: String? = nil, reference: String? = nil, redirectURL: URL? = nil, expiresAt: Date? = nil
    ) {
        self.id = id
        self.amount = amount
        self.currency = currency
        self.operator = `operator`
        self.phone = phone
        self.status = status
        self.failureCode = failureCode
        self.reference = reference
        self.redirectURL = redirectURL
        self.expiresAt = expiresAt
    }
}

extension Payment: Decodable {
    private enum Keys: String, CodingKey {
        case id, amount, currency, `operator`, phone, status, reference
        case failureCode = "failure_code", nextAction = "next_action", expiresAt = "expires_at"
    }

    private struct NextAction: Decodable { let url: URL? }

    public init(from decoder: Decoder) throws {
        let c = try decoder.container(keyedBy: Keys.self)
        id = try c.decode(String.self, forKey: .id)
        amount = try c.decode(Int64.self, forKey: .amount)
        currency = try c.decode(String.self, forKey: .currency)
        `operator` = (try? c.decodeIfPresent(String.self, forKey: .operator)).flatMap { $0.flatMap(Operator.init(rawValue:)) }
        phone = try c.decodeIfPresent(String.self, forKey: .phone) ?? ""
        status = try c.decode(PaymentStatus.self, forKey: .status)
        failureCode = try c.decodeIfPresent(String.self, forKey: .failureCode)
        reference = try c.decodeIfPresent(String.self, forKey: .reference)
        redirectURL = (try? c.decodeIfPresent(NextAction.self, forKey: .nextAction))?.flatMap { $0.url }
        expiresAt = (try c.decodeIfPresent(String.self, forKey: .expiresAt)).flatMap(Payment.parseDate)
    }

    static func parseDate(_ text: String) -> Date? {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        if let d = f.date(from: text) { return d }
        f.formatOptions = [.withInternetDateTime]
        return f.date(from: text)
    }
}

/// What the sheet asks your backend to create.
public struct PaymentRequest: Sendable, Equatable, Encodable {
    public var amount: Int64
    public var currency: String
    /// International format, e.g. +237670000000.
    public var phone: String
    public var `operator`: Operator
    public var reference: String?
}

/// How the sheet ended.
public enum PaymentResult: Sendable, Equatable {
    case succeeded(Payment)
    case failed(Payment)
    case expired(Payment)
    /// The customer closed the sheet before the end. The payment is set if a request was sent.
    case cancelled(Payment?)
}

/// Thrown by a `PaymentBackend`, with a message safe to show to the customer, if any.
public struct PaymentError: Error, Sendable, Equatable {
    public var message: String
    /// Shown to the customer instead of a generic message when not nil.
    public var customerMessage: String?
    /// `true` when trying again may work (network, operator down).
    public var retryable: Bool

    public init(_ message: String, customerMessage: String? = nil, retryable: Bool = true) {
        self.message = message
        self.customerMessage = customerMessage
        self.retryable = retryable
    }
}
