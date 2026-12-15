import { DatabaseSync } from 'node:sqlite';
import { DEFAULT_ACCOUNT, type Transaction, type TransactionStatus, type Transition } from '../domain/transaction.js';
import type { IdempotencyRecord, Store } from '../ports/store.js';

const RESERVED = '';

/** Schema version written in `PRAGMA user_version`. Each step of `MIGRATIONS` moves it up by one. */
const SCHEMA_VERSION = 1;

export interface SqliteStoreOptions {
  /** How long a write waits for another process holding the lock, in milliseconds. Default 5000. */
  busyTimeoutMs?: number;
}

/**
 * Storage in one SQLite file, with Node's built in `node:sqlite` (no dependency).
 *
 * Ideal for a single server or a few processes on the same machine: the file survives
 * restarts, and `saveIfStatus` and `reserveIdempotency` are atomic, so two processes sharing
 * the file still charge and notify once. Use `:memory:` for tests.
 *
 * Older files are migrated in place when opened (see `MIGRATIONS`).
 */
export class SqliteStore implements Store {
  private readonly db: DatabaseSync;

  constructor(path: string, options: SqliteStoreOptions = {}) {
    this.db = new DatabaseSync(path);
    this.db.exec(`
      PRAGMA busy_timeout = ${Math.max(0, Math.floor(options.busyTimeoutMs ?? 5000))};
      PRAGMA journal_mode = WAL;
      PRAGMA synchronous = NORMAL;
    `);
    this.migrate();
  }

  async save(tx: Transaction, transition?: Transition) {
    this.atomic(() => {
      this.db
        .prepare(
          `INSERT INTO transactions (id, object, status, account_id, data) VALUES (?, ?, ?, ?, ?)
           ON CONFLICT (id) DO UPDATE SET object = excluded.object, status = excluded.status,
             account_id = excluded.account_id, data = excluded.data`,
        )
        .run(tx.id, tx.object, tx.status, tx.account_id, JSON.stringify(tx));
      if (transition) this.append(transition);
      return true;
    });
  }

  async saveIfStatus(tx: Transaction, expected: TransactionStatus, transition?: Transition) {
    return this.atomic(() => {
      const r = this.db
        .prepare('UPDATE transactions SET status = ?, data = ? WHERE id = ? AND status = ?')
        .run(tx.status, JSON.stringify(tx), tx.id, expected);
      if (Number(r.changes) !== 1) return false;
      if (transition) this.append(transition);
      return true;
    });
  }

  async get(id: string) {
    const row = this.db.prepare('SELECT data FROM transactions WHERE id = ?').get(id) as { data: string } | undefined;
    return row ? parse(row.data) : null;
  }

  async list(account: string, kind: Transaction['object'], limit: number) {
    const rows = this.db
      .prepare('SELECT data FROM transactions WHERE account_id = ? AND object = ? ORDER BY id DESC LIMIT ?')
      .all(account, kind, limit) as { data: string }[];
    return rows.map((r) => parse(r.data));
  }

  async listOpen() {
    const rows = this.db.prepare("SELECT data FROM transactions WHERE status IN ('pending', 'unconfirmed')").all() as { data: string }[];
    return rows.map((r) => parse(r.data));
  }

  async listTransitions(transactionId: string) {
    const rows = this.db.prepare('SELECT data FROM transitions WHERE transaction_id = ? ORDER BY seq').all(transactionId) as {
      data: string;
    }[];
    return rows.map((r) => JSON.parse(r.data) as Transition);
  }

  async getIdempotency(account: string, key: string) {
    const row = this.db
      .prepare('SELECT fingerprint, transaction_id FROM idempotency_keys WHERE account_id = ? AND key = ?')
      .get(account, key) as { fingerprint: string; transaction_id: string } | undefined;
    return row ? { fingerprint: row.fingerprint, transactionId: row.transaction_id } : null;
  }

  async reserveIdempotency(account: string, key: string, fingerprint: string) {
    const r = this.db
      .prepare(
        `INSERT INTO idempotency_keys (account_id, key, fingerprint, transaction_id) VALUES (?, ?, ?, ?)
         ON CONFLICT (account_id, key) DO NOTHING`,
      )
      .run(account, key, fingerprint, RESERVED);
    return Number(r.changes) === 1;
  }

  async completeIdempotency(account: string, key: string, record: IdempotencyRecord) {
    this.db
      .prepare(
        `INSERT INTO idempotency_keys (account_id, key, fingerprint, transaction_id) VALUES (?, ?, ?, ?)
         ON CONFLICT (account_id, key) DO UPDATE SET fingerprint = excluded.fingerprint, transaction_id = excluded.transaction_id`,
      )
      .run(account, key, record.fingerprint, record.transactionId);
  }

  async releaseIdempotency(account: string, key: string) {
    this.db.prepare('DELETE FROM idempotency_keys WHERE account_id = ? AND key = ?').run(account, key);
  }

  async adjustRefunded(paymentId: string, delta: number) {
    const r = this.db
      .prepare(
        `UPDATE transactions
         SET data = json_set(data, '$.amount_refunded', coalesce(json_extract(data, '$.amount_refunded'), 0) + ?)
         WHERE id = ? AND object = 'payment' AND status = 'succeeded'
           AND coalesce(json_extract(data, '$.amount_refunded'), 0) + ? BETWEEN 0 AND json_extract(data, '$.amount')`,
      )
      .run(delta, paymentId, delta);
    return Number(r.changes) === 1;
  }

  async listRefunds(paymentId: string) {
    const rows = this.db
      .prepare("SELECT data FROM transactions WHERE object = 'refund' AND json_extract(data, '$.payment_id') = ? ORDER BY id DESC")
      .all(paymentId) as { data: string }[];
    return rows.map((r) => parse(r.data));
  }

  /** The schema version of the open file. */
  get schemaVersion(): number {
    return (this.db.prepare('PRAGMA user_version').get() as { user_version: number }).user_version;
  }

  /** Closes the file. The store cannot be used afterwards. */
  close() {
    if (this.db.isOpen) this.db.close();
  }

  private append(t: Transition) {
    this.db.prepare('INSERT INTO transitions (id, transaction_id, data) VALUES (?, ?, ?)').run(t.id, t.transaction_id, JSON.stringify(t));
  }

  /** Runs `fn` in one write transaction: other processes wait, nothing is half written. */
  private atomic(fn: () => boolean): boolean {
    this.db.exec('BEGIN IMMEDIATE');
    try {
      const ok = fn();
      this.db.exec('COMMIT');
      return ok;
    } catch (err) {
      this.db.exec('ROLLBACK');
      throw err;
    }
  }

  /** Brings the file to `SCHEMA_VERSION`. Safe when several processes open the same file at once. */
  private migrate() {
    if (this.schemaVersion >= SCHEMA_VERSION) return;
    this.atomic(() => {
      for (let v = this.schemaVersion; v < SCHEMA_VERSION; v++) {
        this.db.exec(MIGRATIONS[v]!);
        this.db.exec(`PRAGMA user_version = ${v + 1}`);
      }
      return true;
    });
  }
}

/**
 * `MIGRATIONS[n]` moves a file from version n to n + 1. Never edit a released step: add one.
 * Step 0 creates the original tables if they are missing, so new and old files take the same path.
 */
const MIGRATIONS: string[] = [
  `
  CREATE TABLE IF NOT EXISTS transactions (
    id TEXT PRIMARY KEY,
    object TEXT NOT NULL,
    status TEXT NOT NULL,
    data TEXT NOT NULL
  ) STRICT;
  CREATE TABLE IF NOT EXISTS idempotency_keys (
    key TEXT PRIMARY KEY,
    fingerprint TEXT NOT NULL,
    transaction_id TEXT NOT NULL
  ) STRICT;

  -- ADR 0015: every record belongs to an account.
  ALTER TABLE transactions ADD COLUMN account_id TEXT NOT NULL DEFAULT '${DEFAULT_ACCOUNT}';
  UPDATE transactions SET data = json_set(data, '$.account_id', account_id) WHERE json_extract(data, '$.account_id') IS NULL;
  DROP INDEX IF EXISTS transactions_object_id;
  CREATE INDEX transactions_account_object_id ON transactions (account_id, object, id DESC);
  CREATE INDEX IF NOT EXISTS transactions_refunds ON transactions (json_extract(data, '$.payment_id'), id DESC) WHERE object = 'refund';

  CREATE TABLE idempotency_keys_v1 (
    account_id TEXT NOT NULL,
    key TEXT NOT NULL,
    fingerprint TEXT NOT NULL,
    transaction_id TEXT NOT NULL,
    PRIMARY KEY (account_id, key)
  ) STRICT;
  INSERT INTO idempotency_keys_v1 (account_id, key, fingerprint, transaction_id)
    SELECT '${DEFAULT_ACCOUNT}', key, fingerprint, transaction_id FROM idempotency_keys;
  DROP TABLE idempotency_keys;
  ALTER TABLE idempotency_keys_v1 RENAME TO idempotency_keys;

  -- ADR 0014: open transactions include unconfirmed ones, and every status change is logged.
  DROP INDEX IF EXISTS transactions_pending;
  CREATE INDEX transactions_open ON transactions (status) WHERE status IN ('pending', 'unconfirmed');
  CREATE TABLE transitions (
    seq INTEGER PRIMARY KEY,
    id TEXT NOT NULL UNIQUE,
    transaction_id TEXT NOT NULL,
    data TEXT NOT NULL
  ) STRICT;
  CREATE INDEX transitions_transaction ON transitions (transaction_id, seq);
  CREATE TRIGGER transitions_append_only_update BEFORE UPDATE ON transitions BEGIN SELECT RAISE(ABORT, 'transitions are append only'); END;
  CREATE TRIGGER transitions_append_only_delete BEFORE DELETE ON transitions BEGIN SELECT RAISE(ABORT, 'transitions are append only'); END;
  `,
];

/** Rows written by older versions lack newer fields: fill them in. */
function parse(data: string): Transaction {
  const tx = JSON.parse(data) as Partial<Transaction>;
  return {
    ...tx,
    account_id: tx.account_id ?? DEFAULT_ACCOUNT,
    payment_id: tx.payment_id ?? null,
    amount_refunded: tx.amount_refunded ?? 0,
  } as Transaction;
}
