import type { Transaction, TransactionStatus, Transition } from '../domain/transaction.js';

/** What an Idempotency-Key points to: the request fingerprint and the transaction it created. */
export interface IdempotencyRecord {
  fingerprint: string;
  transactionId: string;
}

/**
 * Storage port. Shipped adapters: `MemoryStore` (default) and `SqliteStore` (`@nativia/passerelle-core/sqlite`).
 * An adapter must make `saveIfStatus` and `reserveIdempotency` atomic, which is what lets
 * several Passerelle processes share one database without charging or notifying twice.
 *
 * Every record belongs to an account (ADR 0015). Lists and idempotency keys are scoped by
 * account; ids are globally unique, so `get` reads by id and the engine checks the owner.
 */
export interface Store {
  /**
   * Inserts or replaces a transaction. With a `transition`, appends it in the same atomic step
   * (the creation line, `from: null`).
   */
  save(tx: Transaction, transition?: Transition): Promise<void>;
  /**
   * Replaces the transaction only if its stored status is still `expected` (compare and set), and
   * appends `transition` in the same atomic step. Returns `false` when another process already
   * moved it: nothing is written, and the caller must not emit an event.
   */
  saveIfStatus(tx: Transaction, expected: TransactionStatus, transition?: Transition): Promise<boolean>;
  get(id: string): Promise<Transaction | null>;
  list(account: string, kind: Transaction['object'], limit: number): Promise<Transaction[]>;
  /** Every open (`pending` or `unconfirmed`) transaction of every account, to resume follow-up after a restart. */
  listOpen(): Promise<Transaction[]>;
  /** The history of one transaction, oldest first. Append only: never updated or deleted. */
  listTransitions(transactionId: string): Promise<Transition[]>;
  getIdempotency(account: string, key: string): Promise<IdempotencyRecord | null>;
  /**
   * Claims a key for an account before the operator is called. Returns `false` if the key is
   * already claimed in that account (by a finished request or one still in flight).
   */
  reserveIdempotency(account: string, key: string, fingerprint: string): Promise<boolean>;
  /** Links a reserved key to the transaction it created. */
  completeIdempotency(account: string, key: string, record: IdempotencyRecord): Promise<void>;
  /** Frees a reserved key when the request failed before creating anything. */
  releaseIdempotency(account: string, key: string): Promise<void>;
  /**
   * Adds `delta` (negative to give back) to a succeeded payment's `amount_refunded`, atomically,
   * only if the result stays between 0 and the payment amount. Returns `false` otherwise.
   * A cache: the truth is the sum of the payment's succeeded refunds (ADR 0014).
   */
  adjustRefunded(paymentId: string, delta: number): Promise<boolean>;
  /** Refunds of one payment, newest first. */
  listRefunds(paymentId: string): Promise<Transaction[]>;
}
