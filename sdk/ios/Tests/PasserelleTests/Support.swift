import Foundation
@testable import Passerelle

/// A backend that answers from a script: each status read takes the next answer.
final class FakeBackend: PaymentBackend, @unchecked Sendable {
    private let lock = NSLock()
    private let created: Result<Payment, PaymentError>
    private var reads: [Result<Payment, PaymentError>]
    private(set) var requests: [PaymentRequest] = []

    init(created: Result<Payment, PaymentError> = .success(payment(.pending)), reads: [Result<Payment, PaymentError>] = []) {
        self.created = created
        self.reads = reads
    }

    func createPayment(_ request: PaymentRequest) async throws -> Payment {
        lock.withLock { requests.append(request) }
        return try created.get()
    }

    func getPayment(id: String) async throws -> Payment {
        let next: Result<Payment, PaymentError> = lock.withLock { reads.isEmpty ? .success(payment(.pending)) : reads.removeFirst() }
        return try next.get()
    }
}

func payment(
    _ status: PaymentStatus, failureCode: String? = nil, op: Operator = .mtnMomo,
    redirect: URL? = nil, expiresAt: Date? = nil
) -> Payment {
    Payment(
        id: "pay_01JF8Z3K", amount: 15000, currency: "XAF", operator: op, phone: "+237 6•• ••• •00",
        status: status, failureCode: failureCode, reference: "CMD-1042", redirectURL: redirect, expiresAt: expiresAt
    )
}

let fr = PasserelleStrings(locale: Locale(identifier: "fr_CM"))
let en = PasserelleStrings(locale: Locale(identifier: "en_KE"))
let akwa = Checkout(amount: 15000, currency: "XAF", merchant: "Boutique Akwa", reference: "CMD-1042")
let nineAM = Date(timeIntervalSince1970: 1_797_325_200) // 2026-12-15 09:00 UTC
