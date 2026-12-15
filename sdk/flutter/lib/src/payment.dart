import 'operator.g.dart';

export 'operator.g.dart';

/// Lifecycle of a payment. Only [pending] can still change.
enum PaymentStatus {
  pending,
  succeeded,
  failed,
  expired;

  bool get isFinal => this != pending;

  static PaymentStatus fromId(String? id) => values.firstWhere((s) => s.name == id, orElse: () => pending);
}

/// A payment as Passerelle describes it. Amounts are integers in the currency's minor unit
/// (ISO 4217): 15000 XAF is 15 000 FCFA, 50000 KES is 500.00 KES.
class Payment {
  const Payment({
    required this.id,
    required this.amount,
    required this.currency,
    required this.operator,
    required this.phone,
    required this.status,
    this.failureCode,
    this.reference,
    this.redirectUrl,
    this.expiresAt,
  });

  final String id;
  final int amount;
  final String currency;
  final Operator? operator;

  /// Masked or full number, as your backend returns it.
  final String phone;
  final PaymentStatus status;
  final String? failureCode;
  final String? reference;

  /// When the operator needs the customer to open a page or an app (Wave, Orange Money).
  final String? redirectUrl;

  /// After this instant a pending payment expires.
  final DateTime? expiresAt;

  /// Reads the JSON Passerelle returns (`POST /v1/payments`, `GET /v1/checkout/{id}`).
  factory Payment.fromJson(Map<String, dynamic> json) {
    final next = json['next_action'];
    final expires = json['expires_at'];
    return Payment(
      id: json['id'] as String,
      amount: (json['amount'] as num).toInt(),
      currency: json['currency'] as String,
      operator: Operator.fromId(json['operator'] as String?),
      phone: (json['phone'] as String?) ?? '',
      status: PaymentStatus.fromId(json['status'] as String?),
      failureCode: json['failure_code'] as String?,
      reference: json['reference'] as String?,
      redirectUrl: next is Map ? next['url'] as String? : null,
      expiresAt: expires is String ? DateTime.tryParse(expires) : null,
    );
  }
}

/// What the sheet asks your backend to create.
class PaymentRequest {
  const PaymentRequest({
    required this.amount,
    required this.currency,
    required this.phone,
    required this.operator,
    this.reference,
  });

  final int amount;
  final String currency;

  /// International format, e.g. +237670000000.
  final String phone;
  final Operator operator;
  final String? reference;

  Map<String, dynamic> toJson() => {
    'amount': amount,
    'currency': currency,
    'phone': phone,
    'operator': operator.id,
    if (reference != null) 'reference': reference,
  };
}

/// How the sheet ended.
sealed class PaymentResult {
  const PaymentResult();
}

final class PaymentSucceeded extends PaymentResult {
  const PaymentSucceeded(this.payment);
  final Payment payment;
}

final class PaymentFailed extends PaymentResult {
  const PaymentFailed(this.payment);
  final Payment payment;
}

final class PaymentExpired extends PaymentResult {
  const PaymentExpired(this.payment);
  final Payment payment;
}

/// The customer closed the sheet before the end. [payment] is set if a request was sent.
final class PaymentCancelled extends PaymentResult {
  const PaymentCancelled([this.payment]);
  final Payment? payment;
}

/// Thrown by a [PaymentBackend] with a message safe to show to the customer, if any.
class PaymentException implements Exception {
  const PaymentException(this.message, {this.customerMessage, this.retryable = true});

  final String message;

  /// Shown to the customer instead of a generic message when not null.
  final String? customerMessage;

  /// `true` when trying again may work (network, operator down).
  final bool retryable;

  @override
  String toString() => 'PaymentException: $message';
}
