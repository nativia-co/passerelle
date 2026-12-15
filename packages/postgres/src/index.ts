import type { IdempotencyRecord, Store, Transaction, TransactionStatus } from '@nativia/passerelle-core';
import pg from 'pg';

const RESERVED = '';

export interface PostgresStoreOptions {
  /** A `postgres://` URL, or your own `pg.Pool` (the store then leaves it open on `close()`). */
  connection: string | pg.Pool;
  /** Prefix of the two tables, to share a database with your app. Default `passerelle_`. */
  tablePrefix?: string;
  /** Pool size when the store creates the pool. Default 10. */
  max?: number;
}

/**
 * Storage in PostgreSQL, for several Passerelle servers behind a load balancer.
 *
 * `saveIfStatus`, `reserveIdempotency` and `adjustRefunded` are single atomic statements, so
 * two servers handling the same webhook or the same retried request still charge, refund and
 * notify once. The tables are created on first use, under an advisory lock so that servers
 * starting together do not race.
 */
export class PostgresStore implements Store {
  private readonly pool: pg.Pool;
  private readonly ownsPool: boolean;
  private readonly tx: string;
  private readonly keys: string;
  private ready: Promise<void> | undefined;

  constructor(options: PostgresStoreOptions | string) {
    const o = typeof options === 'string' ? { connection: options } : options;
    const prefix = o.tablePrefix ?? 'passerelle_';
    if (!/^[a-z_][a-z0-9_]*$/.test(prefix)) throw new Error(`tablePrefix must be lowercase letters, digits and _: ${prefix}`);
    this.tx = `${prefix}transactions`;
    this.keys = `${prefix}idempotency_keys`;
    if (typeof o.connection === 'string') {
      this.pool = new pg.Pool({ connectionString: o.connection, max: o.max ?? 10 });
      this.ownsPool = true;
    } else {
      this.pool = o.connection;
      this.ownsPool = false;
    }
  }

  /** Creates the tables if needed. Called before the first query; call it yourself to fail fast at startup. */
  migrate(): Promise<void> {
    this.ready ??= this.createTables().catch((err) => {
      this.ready = undefined;
      throw err;
    });
    return this.ready;
  }

  private async createTables() {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      await client.query('SELECT pg_advisory_xact_lock(hashtext($1))', [this.tx]);
      await client.query(`
        CREATE TABLE IF NOT EXISTS ${this.tx} (
          id text PRIMARY KEY,
          object text NOT NULL,
          status text NOT NULL,
          payment_id text,
          data jsonb NOT NULL
        );
        CREATE INDEX IF NOT EXISTS ${this.tx}_object_id ON ${this.tx} (object, id DESC);
        CREATE INDEX IF NOT EXISTS ${this.tx}_pending ON ${this.tx} (status) WHERE status = 'pending';
        CREATE INDEX IF NOT EXISTS ${this.tx}_refunds ON ${this.tx} (payment_id, id DESC) WHERE object = 'refund';
        CREATE TABLE IF NOT EXISTS ${this.keys} (
          key text PRIMARY KEY,
          fingerprint text NOT NULL,
          transaction_id text NOT NULL
        );
      `);
      await client.query('COMMIT');
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {});
      throw err;
    } finally {
      client.release();
    }
  }

  private async query<R extends pg.QueryResultRow>(text: string, values: unknown[]) {
    await this.migrate();
    return this.pool.query<R>(text, values);
  }

  async save(t: Transaction) {
    await this.query(
      `INSERT INTO ${this.tx} (id, object, status, payment_id, data) VALUES ($1, $2, $3, $4, $5)
       ON CONFLICT (id) DO UPDATE SET object = excluded.object, status = excluded.status,
         payment_id = excluded.payment_id, data = excluded.data`,
      [t.id, t.object, t.status, t.payment_id, JSON.stringify(t)],
    );
  }

  async saveIfStatus(t: Transaction, expected: TransactionStatus) {
    const r = await this.query(`UPDATE ${this.tx} SET status = $1, data = $2 WHERE id = $3 AND status = $4`, [
      t.status,
      JSON.stringify(t),
      t.id,
      expected,
    ]);
    return r.rowCount === 1;
  }

  async get(id: string) {
    const r = await this.query<{ data: Transaction }>(`SELECT data FROM ${this.tx} WHERE id = $1`, [id]);
    return r.rows[0] ? parse(r.rows[0].data) : null;
  }

  async list(kind: Transaction['object'], limit: number) {
    const r = await this.query<{ data: Transaction }>(`SELECT data FROM ${this.tx} WHERE object = $1 ORDER BY id DESC LIMIT $2`, [
      kind,
      limit,
    ]);
    return r.rows.map((row) => parse(row.data));
  }

  async listPending() {
    const r = await this.query<{ data: Transaction }>(`SELECT data FROM ${this.tx} WHERE status = 'pending'`, []);
    return r.rows.map((row) => parse(row.data));
  }

  async getIdempotency(key: string) {
    const r = await this.query<{ fingerprint: string; transaction_id: string }>(
      `SELECT fingerprint, transaction_id FROM ${this.keys} WHERE key = $1`,
      [key],
    );
    const row = r.rows[0];
    return row ? { fingerprint: row.fingerprint, transactionId: row.transaction_id } : null;
  }

  async reserveIdempotency(key: string, fingerprint: string) {
    const r = await this.query(
      `INSERT INTO ${this.keys} (key, fingerprint, transaction_id) VALUES ($1, $2, $3) ON CONFLICT (key) DO NOTHING`,
      [key, fingerprint, RESERVED],
    );
    return r.rowCount === 1;
  }

  async completeIdempotency(key: string, record: IdempotencyRecord) {
    await this.query(
      `INSERT INTO ${this.keys} (key, fingerprint, transaction_id) VALUES ($1, $2, $3)
       ON CONFLICT (key) DO UPDATE SET fingerprint = excluded.fingerprint, transaction_id = excluded.transaction_id`,
      [key, record.fingerprint, record.transactionId],
    );
  }

  async releaseIdempotency(key: string) {
    await this.query(`DELETE FROM ${this.keys} WHERE key = $1`, [key]);
  }

  async adjustRefunded(paymentId: string, delta: number) {
    const r = await this.query(
      `UPDATE ${this.tx}
       SET data = jsonb_set(data, '{amount_refunded}', to_jsonb(coalesce((data->>'amount_refunded')::bigint, 0) + $1::bigint))
       WHERE id = $2 AND object = 'payment' AND status = 'succeeded'
         AND coalesce((data->>'amount_refunded')::bigint, 0) + $1::bigint BETWEEN 0 AND (data->>'amount')::bigint`,
      [delta, paymentId],
    );
    return r.rowCount === 1;
  }

  async listRefunds(paymentId: string) {
    const r = await this.query<{ data: Transaction }>(
      `SELECT data FROM ${this.tx} WHERE object = 'refund' AND payment_id = $1 ORDER BY id DESC`,
      [paymentId],
    );
    return r.rows.map((row) => parse(row.data));
  }

  /** Closes the pool the store created. A pool you passed in stays open. */
  async close() {
    if (this.ownsPool) await this.pool.end();
  }
}

function parse(tx: Partial<Transaction>): Transaction {
  return { ...tx, payment_id: tx.payment_id ?? null, amount_refunded: tx.amount_refunded ?? 0 } as Transaction;
}
