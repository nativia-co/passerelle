import Foundation

/// Where the sheet creates payments and reads their status.
///
/// The app never holds the Passerelle secret key: it asks **your** backend to create the
/// payment, and your backend calls `POST /v1/payments` with the key. Implement this to plug in
/// your own API client, or use `HTTPPaymentBackend`.
public protocol PaymentBackend: Sendable {
    func createPayment(_ request: PaymentRequest) async throws -> Payment
    func getPayment(id: String) async throws -> Payment
}

/// A ready made `PaymentBackend` over HTTP, with no dependency.
///
/// - Creation: `POST createURL` with `{"amount", "currency", "phone", "operator", "reference"}`.
///   Your endpoint checks the order, calls Passerelle with its secret key and returns the payment
///   JSON as Passerelle sent it.
/// - Status: `GET {passerelleURL}/v1/checkout/{id}`, the public view Passerelle serves without any
///   key (amount, status, masked number). Pass `statusURL` to read it from your backend instead.
public struct HTTPPaymentBackend: PaymentBackend {
    public var createURL: URL
    public var passerelleURL: URL?
    public var statusURL: (@Sendable (String) -> URL)?
    /// Called before each request, e.g. to add your user's session token.
    public var headers: @Sendable () async -> [String: String]
    public var session: URLSession

    public init(
        createURL: URL,
        passerelleURL: URL? = nil,
        statusURL: (@Sendable (String) -> URL)? = nil,
        headers: @escaping @Sendable () async -> [String: String] = { [:] },
        session: URLSession = .shared
    ) {
        precondition(passerelleURL != nil || statusURL != nil, "Give passerelleURL or statusURL")
        self.createURL = createURL
        self.passerelleURL = passerelleURL
        self.statusURL = statusURL
        self.headers = headers
        self.session = session
    }

    public func createPayment(_ request: PaymentRequest) async throws -> Payment {
        try await send("POST", createURL, body: try JSONEncoder().encode(request))
    }

    public func getPayment(id: String) async throws -> Payment {
        let url = statusURL?(id) ?? passerelleURL!.appendingPathComponent("v1/checkout").appendingPathComponent(id)
        return try await send("GET", url, body: nil)
    }

    private func send(_ method: String, _ url: URL, body: Data?) async throws -> Payment {
        var req = URLRequest(url: url, timeoutInterval: 20)
        req.httpMethod = method
        req.setValue("application/json", forHTTPHeaderField: "Accept")
        for (k, v) in await headers() { req.setValue(v, forHTTPHeaderField: k) }
        if let body {
            req.httpBody = body
            req.setValue("application/json", forHTTPHeaderField: "Content-Type")
        }
        let data: Data
        let response: URLResponse
        do {
            (data, response) = try await session.data(for: req)
        } catch {
            throw PaymentError("Network error: \(error.localizedDescription)")
        }
        let code = (response as? HTTPURLResponse)?.statusCode ?? 0
        guard (200...299).contains(code) else {
            struct Wrapper: Decodable { struct E: Decodable { let message: String? }; let error: E? }
            let message = (try? JSONDecoder().decode(Wrapper.self, from: data))?.error?.message
                ?? String(decoding: data.prefix(200), as: UTF8.self)
            throw PaymentError("HTTP \(code): \(message)", retryable: code >= 500 || code == 429)
        }
        do {
            return try JSONDecoder().decode(Payment.self, from: data)
        } catch {
            throw PaymentError("Unexpected response: \(error)", retryable: false)
        }
    }
}
