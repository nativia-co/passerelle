package co.nativia.passerelle

import androidx.compose.runtime.Immutable

/** Lifecycle of a payment. Only [Pending] can still change. */
public enum class PaymentStatus(public val id: String) {
    Pending("pending"),
    Succeeded("succeeded"),
    Failed("failed"),
    Expired("expired"),
    ;

    public val isFinal: Boolean get() = this != Pending

    public companion object {
        public fun fromId(id: String): PaymentStatus = entries.firstOrNull { it.id == id } ?: Pending
    }
}

/**
 * A payment as Passerelle describes it. Amounts are integers in the currency's minor unit
 * (ISO 4217): 15000 XAF is 15 000 FCFA, 50000 KES is 500.00 KES.
 */
@Immutable
public data class Payment(
    val id: String,
    val amount: Long,
    val currency: String,
    val operator: Operator?,
    /** Masked or full number, as your backend returns it. */
    val phone: String,
    val status: PaymentStatus,
    val failureCode: String? = null,
    val reference: String? = null,
    /** When the operator needs the customer to open a page or an app (Wave, Orange Money). */
    val redirectUrl: String? = null,
    /** ISO 8601 instant after which a pending payment expires. */
    val expiresAt: String? = null,
)

/** What the sheet asks your backend to create. */
@Immutable
public data class PaymentRequest(
    val amount: Long,
    val currency: String,
    /** International format, e.g. +237670000000. */
    val phone: String,
    val operator: Operator,
    val reference: String?,
)

/** How the sheet ended, given to `onResult`. */
public sealed interface PaymentResult {
    public data class Succeeded(val payment: Payment) : PaymentResult
    public data class Failed(val payment: Payment) : PaymentResult
    public data class Expired(val payment: Payment) : PaymentResult
    /** The customer closed the sheet before paying. `payment` is set if a request was sent. */
    public data class Cancelled(val payment: Payment?) : PaymentResult
}

/** Thrown by a [PaymentBackend] with a message safe to show to the customer, if any. */
public class PaymentException(
    message: String,
    /** Shown to the customer instead of a generic message when not null. */
    public val customerMessage: String? = null,
    /** `true` when trying again may work (network, operator down). */
    public val retryable: Boolean = true,
    cause: Throwable? = null,
) : Exception(message, cause)
