import Foundation

/// What the merchant asks for. The customer only chooses the operator and types the number.
public struct Checkout: Sendable, Equatable {
    public var amount: Int64
    public var currency: String
    public var merchant: String
    public var reference: String?
    public var country: Country
    private var only: [Operator]?

    /// `operators` defaults to the ones that work in `country`.
    public init(
        amount: Int64, currency: String, merchant: String, reference: String? = nil,
        country: Country = .cameroon, operators: [Operator]? = nil
    ) {
        self.amount = amount
        self.currency = currency
        self.merchant = merchant
        self.reference = reference
        self.country = country
        self.only = operators
    }

    public var operators: [Operator] { only ?? country.operators }
}

/// Every screen the sheet can show.
public enum SheetState: Sendable, Equatable {
    /// `error` is shown under the number field when the last attempt failed before reaching the
    /// phone. `SheetState.genericError` stands for the sheet's own message.
    case entering(operator: Operator? = nil, digits: String = "", error: String? = nil)
    case sending(operator: Operator, digits: String)
    /// `offline`: the status could not be read; the sheet says so and keeps trying.
    case waiting(Payment, secondsLeft: Int? = nil, offline: Bool = false)
    case done(Payment)

    public static let genericError = "generic"
}

/// The sheet's logic, without any UI: create the payment, follow it until a final status, and
/// survive slow or flaky networks (a failed status read is retried, never shown as a failure).
@MainActor
public final class PaymentSheetController: ObservableObject {
    public let checkout: Checkout
    @Published public private(set) var state: SheetState

    private let backend: PaymentBackend
    private let now: () -> Date
    private let firstPoll: TimeInterval
    private let maxPoll: TimeInterval
    private var run = 0
    private var lastDigits = ""

    public init(
        checkout: Checkout,
        backend: PaymentBackend,
        now: @escaping () -> Date = Date.init,
        firstPoll: TimeInterval = 1,
        maxPoll: TimeInterval = 5
    ) {
        self.checkout = checkout
        self.backend = backend
        self.now = now
        self.firstPoll = firstPoll
        self.maxPoll = maxPoll
        state = .entering(operator: checkout.operators.count == 1 ? checkout.operators[0] : nil)
    }

    /// The payment once it was created, even if the customer leaves before the end.
    public var payment: Payment? {
        switch state {
        case let .waiting(p, _, _), let .done(p): p
        default: nil
        }
    }

    public var canPay: Bool {
        guard case let .entering(op, digits, _) = state else { return false }
        return op != nil && Phone.isComplete(digits, country: checkout.country)
    }

    public func selectOperator(_ op: Operator) {
        guard case let .entering(_, digits, _) = state else { return }
        state = .entering(operator: op, digits: digits)
    }

    public func typeNumber(_ input: String) {
        guard case let .entering(op, _, _) = state else { return }
        let digits = Phone.digits(input, country: checkout.country)
        let detected = Phone.detectOperator(digits, country: checkout.country)
        let usable = detected.flatMap { checkout.operators.contains($0) ? $0 : nil }
        state = .entering(operator: usable ?? op, digits: digits)
    }

    public func pay() async {
        guard canPay, case let .entering(op?, digits, _) = state else { return }
        run += 1
        let current = run
        lastDigits = digits
        state = .sending(operator: op, digits: digits)
        let created: Payment
        do {
            created = try await backend.createPayment(PaymentRequest(
                amount: checkout.amount,
                currency: checkout.currency,
                phone: Phone.e164(digits, country: checkout.country),
                operator: op,
                reference: checkout.reference
            ))
        } catch {
            if current == run {
                let message = (error as? PaymentError)?.customerMessage ?? SheetState.genericError
                state = .entering(operator: op, digits: digits, error: message)
            }
            return
        }
        if current == run { await follow(created, run: current) }
    }

    /// After a failure or an expiry: back to the form, number kept, to send a new request.
    public func retry() {
        guard case let .done(p) = state, p.status != .succeeded else { return }
        state = .entering(operator: p.operator, digits: lastDigits)
    }

    /// Asks for the status right now, e.g. when the customer comes back from the operator app.
    public func refreshNow() async {
        guard case let .waiting(p, _, _) = state else { return }
        run += 1
        await follow(p, run: run, immediately: true)
    }

    /// Stops following the payment. The sheet calls it when it closes.
    public func stop() { run += 1 }

    private func follow(_ initial: Payment, run current: Int, immediately: Bool = false) async {
        var payment = initial
        var interval = immediately ? 0 : firstPoll
        state = .waiting(payment, secondsLeft: secondsLeft(payment))
        while current == run && !payment.status.isFinal {
            if interval > 0 { try? await Task.sleep(nanoseconds: UInt64(interval * 1_000_000_000)) }
            if current != run { return }
            do {
                payment = try await backend.getPayment(id: payment.id)
                if current != run { return }
                state = .waiting(payment, secondsLeft: secondsLeft(payment))
            } catch {
                if current != run { return }
                state = .waiting(payment, secondsLeft: secondsLeft(payment), offline: true)
            }
            interval = min((interval == 0 ? firstPoll : interval) * 1.5, maxPoll)
        }
        if current == run { state = .done(payment) }
    }

    private func secondsLeft(_ p: Payment) -> Int? {
        guard let at = p.expiresAt else { return nil }
        return max(0, Int(at.timeIntervalSince(now())))
    }
}
