import type { Currency } from './money.js';
import { OPERATOR_IDS, type OperatorId } from './operators.generated.js';

export type { Currency };

/**
 * Open Mobile Money API: the normalized data model shared by every connector.
 * See spec/openapi.yaml for the HTTP contract.
 */

/** Generated from design/operators/operators.json, the list every SDK reads too. */
export type Operator = OperatorId;

export const OPERATORS: readonly Operator[] = OPERATOR_IDS;


/**
 * Lifecycle of a transaction (ADR 0014). `pending` and `unconfirmed` are open; the others are final.
 *
 * `unconfirmed`: the delay passed, or the operator's answer was lost, and the operator has not
 * confirmed whether money moved. Do not deliver, do not cancel: follow-up or reconciliation
 * moves it to a final status later.
 */
export type TransactionStatus = 'pending' | 'unconfirmed' | 'succeeded' | 'failed' | 'expired';

export const FINAL_STATUSES: readonly TransactionStatus[] = ['succeeded', 'failed', 'expired'];
export const OPEN_STATUSES: readonly TransactionStatus[] = ['pending', 'unconfirmed'];

/** The account of a single merchant installation (ADR 0015). */
export const DEFAULT_ACCOUNT = 'acct_default';

/** Normalized reasons for a failure, whatever the operator said. */
export type FailureCode =
  | 'insufficient_funds'
  | 'rejected_by_user'
  | 'invalid_account'
  | 'limit_exceeded'
  | 'operator_unavailable'
  | 'operator_error'
  | 'timeout';

/** A refund sends money back to the payer of a succeeded payment. */
export type TransactionKind = 'payment' | 'payout' | 'refund';

export interface Transaction {
  /** Passerelle identifier, e.g. `pay_01J...` or `po_01J...`. */
  id: string;
  object: TransactionKind;
  /** The merchant account that owns the transaction (ADR 0015). `acct_default` for a single merchant. */
  account_id: string;
  /**
   * Amount in the currency's minor unit (ISO 4217). XAF and XOF have none: 500 means 500 FCFA.
   * KES has 2: 50000 means 500.00 KES. See `MINOR_UNITS`.
   */
  amount: number;
  currency: Currency;
  operator: Operator;
  /** Customer phone number in E.164 format, e.g. +237670000000. */
  phone: string;
  status: TransactionStatus;
  failure_code: FailureCode | null;
  failure_message: string | null;
  /** Your own reference (order id, invoice number...). */
  reference: string | null;
  description: string | null;
  metadata: Record<string, string>;
  /** Identifier given by the operator, once known. */
  operator_reference: string | null;
  /** On a refund: the payment it gives money back for. `null` on payments and payouts. */
  payment_id: string | null;
  /**
   * On a payment: the part already refunded or being refunded, in the minor unit. Refunds in
   * progress count, so two refunds can never return more than was paid. `0` elsewhere.
   */
  amount_refunded: number;
  /**
   * What the customer must do next, when the operator needs it. For Wave and Orange Money Web
   * Payment, open `url` (in a browser or the operator app) so the customer can confirm.
   */
  next_action: { type: 'redirect'; url: string } | null;
  /** `false` when the transaction was handled by the simulator or a sandbox. */
  livemode: boolean;
  created_at: string;
  /** After this instant a pending transaction becomes `expired`. */
  expires_at: string;
  updated_at: string;
}

export interface CreateTransactionInput {
  amount: number;
  currency: Currency;
  phone: string;
  operator?: Operator;
  reference?: string;
  description?: string;
  metadata?: Record<string, string>;
}

export type EventType =
  | 'payment.unconfirmed'
  | 'payment.succeeded'
  | 'payment.failed'
  | 'payment.expired'
  | 'payout.unconfirmed'
  | 'payout.succeeded'
  | 'payout.failed'
  | 'payout.expired'
  | 'refund.unconfirmed'
  | 'refund.succeeded'
  | 'refund.failed'
  | 'refund.expired';

export interface CreateRefundInput {
  /** In the minor unit. Defaults to what is left to refund on the payment. */
  amount?: number;
  /** Shown to the customer by some operators. */
  reason?: string;
  metadata?: Record<string, string>;
}

export interface PasserelleEvent {
  id: string;
  object: 'event';
  type: EventType;
  created_at: string;
  data: Transaction;
}

/** What moved a transaction from one status to the next. */
export type TransitionSource = 'api' | 'operator' | 'timer' | 'recovery' | 'reconciliation' | 'manual';

/**
 * One immutable line of a transaction's history (ADR 0014). Written in the same atomic step as
 * the status change, never updated or deleted. The transaction is a projection of its transitions.
 */
export interface Transition {
  id: string;
  object: 'transition';
  transaction_id: string;
  account_id: string;
  from: TransactionStatus | null;
  to: TransactionStatus;
  source: TransitionSource;
  failure_code: FailureCode | null;
  created_at: string;
}
