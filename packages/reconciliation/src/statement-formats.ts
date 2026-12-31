import {
  isCurrency,
  MINOR_UNITS,
  type Currency,
  type Operator,
  type StatementEntryInput,
  type TransactionKind,
  type TransactionStatus,
} from '@nativia/passerelle-core';

/**
 * Statement format adapters. Each operator exports a different file: delimiters, header
 * languages, dates and amounts differ. Every adapter normalizes a line to the same
 * `StatementEntryInput`, keeping the source record in `raw` for the audit.
 *
 * Amounts on operator statements are in major units ("1 500,00" means 1 500 FCFA or
 * 1 500.00 KES); the parser converts them to the currency's minor unit without floating point.
 */

export interface StatementFormatInfo {
  id: string;
  label: string;
  description: string;
  content_type: 'text/csv' | 'application/json';
  /** Operators this adapter is written for. `null`: any operator. */
  operators: readonly Operator[] | null;
  example: string;
}

export interface StatementParseOptions {
  /** Time zone of dates without an offset. Default UTC. */
  timezone?: string;
  defaultCurrency?: Currency;
  /** Whether the generic `amount` column is in major units (default) or minor units. */
  amountUnit?: 'major' | 'minor';
}

/** A row-level statement error. The line and field names are part of the message. */
export class StatementFormatError extends Error {
  constructor(
    message: string,
    readonly line?: number,
    readonly field?: string,
  ) {
    super(message);
    this.name = 'StatementFormatError';
  }
}

const FORMAT_INFOS: StatementFormatInfo[] = [
  {
    id: 'mtn_momo_csv',
    label: 'MTN MoMo statement (CSV)',
    description:
      'MTN MoMo CSV export. Recognizes Transaction ID, Financial Transaction ID, External ID, Amount, Currency, Payer MSISDN, Status, Date, Reference and Type.',
    content_type: 'text/csv',
    operators: ['mtn_momo'],
    example:
      'Transaction ID;Financial Transaction ID;External ID;Amount;Currency;Payer MSISDN;Status;Date;Reference;Type\nMP2612200001;900000000001;CMD-1042;15,000;XAF;+237670000123;SUCCESSFUL;2026-12-20 12:30:00;CMD-1042;PAYMENT\n',
  },
  {
    id: 'orange_money_csv',
    label: 'Orange Money statement (CSV)',
    description:
      'Orange Money CSV export, including French headers (Référence marchand, Montant, Devise, Statut...), DD/MM/YYYY dates and amounts such as "7 500,00".',
    content_type: 'text/csv',
    operators: ['orange_money'],
    example:
      'ID transaction;Référence marchand;Type;Montant;Devise;Statut;Date;MSISDN;Référence paiement\nOM-777;INV-77;PAIEMENT;7 500,00;XAF;RÉUSSI;20/12/2026 13:05;+237699000111;\n',
  },
  {
    id: 'wave_json',
    label: 'Wave statement (JSON)',
    description: 'Wave JSON export (an array, or an object with transactions/data). Uses id, client_reference, amount, currency, status, timestamp, counterparty_phone, type.',
    content_type: 'application/json',
    operators: ['wave'],
    example:
      '{"transactions":[{"id":"wave_123","client_reference":"CMD-77","amount":"7500","currency":"XOF","status":"succeeded","timestamp":"2026-12-20T12:30:00Z","type":"payment","counterparty_phone":"+221770000123"}]}\n',
  },
  {
    id: 'mpesa_csv',
    label: 'M-Pesa statement (CSV)',
    description:
      'M-Pesa receipt CSV. Recognizes Receipt Number, Amount, Transaction Date, Phone Number, Status, Transaction Type, Reference. Currency defaults to KES. Amounts are in major units (1500.00 KES becomes 150000).',
    content_type: 'text/csv',
    operators: ['mpesa'],
    example:
      'Receipt Number,Merchant Request ID,Amount,Currency,Transaction Date,Phone Number,Status,Transaction Type,Reference\nUHD1234567,merchant-77,1500.00,KES,2026-12-20 12:30:00,+254700000123,COMPLETED,Pay Bill,INV-77\n',
  },
  {
    id: 'generic_csv',
    label: 'Generic statement (CSV)',
    description:
      'CSV with a header row. Flexible header names (operator_reference/transaction_id/receipt, reference, type, status, amount, currency, date, phone, payment_reference). Delimiter is detected.',
    content_type: 'text/csv',
    operators: null,
    example:
      'transaction_id,reference,type,status,amount,currency,date,phone\nOP-1,ORDER-1,payment,succeeded,1000,XAF,2026-12-20T12:00:00Z,+237670000123\n',
  },
  {
    id: 'generic_json',
    label: 'Generic statement (JSON)',
    description:
      'JSON array, or an object with entries/transactions/records/data. Same flexible field names as generic_csv, or amount_minor for an amount already in minor units.',
    content_type: 'application/json',
    operators: null,
    example:
      '[{"operator_reference":"OP-1","reference":"ORDER-1","type":"payment","status":"succeeded","amount":1000,"currency":"XAF","occurred_at":"2026-12-20T12:00:00Z","phone":"+237670000123"}]\n',
  },
  {
    id: 'normalized_json',
    label: 'Normalized entries (JSON)',
    description:
      'Entries already normalized to Passerelle JSON (amount in minor units). Send them as `entries` in the import request; no content parsing is done.',
    content_type: 'application/json',
    operators: null,
    example:
      '{"entries":[{"kind":"payment","status":"succeeded","amount":1000,"currency":"XAF","occurred_at":"2026-12-20T12:00:00Z","operator_reference":"OP-1","reference":"ORDER-1"}]}\n',
  },
];

const FORMATS = new Map(FORMAT_INFOS.map((f) => [f.id, f]));

export function listStatementFormats(): StatementFormatInfo[] {
  return FORMAT_INFOS.map((f) => ({ ...f, operators: f.operators ? [...f.operators] : null }));
}

export function isStatementFormat(id: string): boolean {
  return FORMATS.has(id);
}

// ---------------------------------------------------------------------------------------------
// Public entry points

export function parseStatement(formatId: string, content: string, options: StatementParseOptions = {}): StatementEntryInput[] {
  const format = FORMATS.get(formatId);
  if (!format) throw new StatementFormatError(`Unknown statement format "${formatId}". See GET /v1/reconciliation/formats.`);
  if (format.id === 'normalized_json')
    throw new StatementFormatError('normalized_json takes `entries`, not raw `content`. Send entries as a JSON array.');
  if (typeof content !== 'string' || content.trim().length === 0) throw new StatementFormatError('The statement is empty');
  const context: ParseContext = {
    timezone: options.timezone ?? 'UTC',
    ...(options.defaultCurrency ? { defaultCurrency: options.defaultCurrency } : {}),
    amountUnit: options.amountUnit ?? 'major',
  };
  try {
    return format.content_type === 'application/json'
      ? parseJsonStatement(content, context)
      : parseCsvStatement(content, context);
  } catch (err) {
    if (err instanceof StatementFormatError) throw err;
    throw new StatementFormatError(err instanceof Error ? err.message : String(err));
  }
}

/** Validates and normalizes an entry that was already parsed (or sent by an API caller). */
export function normalizeStatementEntry(input: unknown, line: number): StatementEntryInput {
  if (!isRecord(input)) throw new StatementFormatError(`line ${line}: entry must be a JSON object`, line);
  const raw = isRecord(input.raw) ? input.raw : {};
  const kind = input.kind === undefined ? 'payment' : normalizeKind(String(input.kind), line);
  const status = typeof input.status === 'string' ? normalizeStatus(input.status, line) : fail('missing status', line, 'status');
  const amount = input.amount;
  if (typeof amount !== 'number' || !Number.isSafeInteger(amount) || amount <= 0)
    throw new StatementFormatError(`line ${line}: amount must be a positive integer in the currency's minor unit`, line, 'amount');
  if (typeof input.currency !== 'string' || !isCurrency(input.currency))
    throw new StatementFormatError(`line ${line}: currency must be an ISO 4217 code (XAF, XOF, KES...)`, line, 'currency');
  const currency = input.currency;
  if (typeof input.occurred_at !== 'string' || Number.isNaN(Date.parse(input.occurred_at)))
    throw new StatementFormatError(`line ${line}: occurred_at must be an ISO 8601 date`, line, 'occurred_at');
  const fee = input.fee ?? null;
  if (fee !== null && (typeof fee !== 'number' || !Number.isSafeInteger(fee) || fee < 0))
    throw new StatementFormatError(`line ${line}: fee must be a non-negative integer in minor units`, line, 'fee');
  return {
    kind,
    status,
    amount,
    currency,
    occurred_at: new Date(input.occurred_at).toISOString(),
    operator_reference: optionalText(input.operator_reference),
    reference: optionalText(input.reference),
    payment_reference: optionalText(input.payment_reference),
    phone: optionalText(input.phone),
    fee,
    line,
    raw,
  };
}

// ---------------------------------------------------------------------------------------------
// CSV

interface ParseContext {
  timezone: string;
  defaultCurrency?: Currency;
  amountUnit: 'major' | 'minor';
}

function parseCsvStatement(content: string, context: ParseContext): StatementEntryInput[] {
  const text = content.replace(/^\uFEFF/, '');
  const delimiter = detectDelimiter(text);
  const rows = parseDelimited(text, delimiter);
  const headerRow = rows[0];
  if (!headerRow) throw new StatementFormatError('The CSV has no header row');
  const headers = headerRow.map((h) => h.trim());
  if (headers.every((h) => h.length === 0)) throw new StatementFormatError('The CSV header row is empty');
  const normalizedIndexes = headers.map((h) => normalizeLabel(h));
  const entries: StatementEntryInput[] = [];
  for (let r = 1; r < rows.length; r++) {
    const cells = rows[r]!;
    const line = r + 1;
    const raw: Record<string, unknown> = { _line: line };
    const values: Record<string, string> = {};
    for (let c = 0; c < headers.length; c++) {
      const header = headers[c]!;
      const cell = (cells[c] ?? '').trim();
      raw[header] = cell;
      const key = normalizedIndexes[c]!;
      if (key && !(key in values)) values[key] = cell;
    }
    if (Object.values(values).every((v) => v.length === 0)) continue;
    entries.push(mapEntry(values, raw, line, context));
  }
  return entries;
}

function detectDelimiter(text: string): string {
  const firstLine = text.split(/\r?\n/).find((l) => l.trim().length > 0) ?? '';
  const candidates = [';', ',', '\t', '|'];
  let best = ',';
  let bestCount = 0;
  for (const candidate of candidates) {
    let count = 0;
    let inQuotes = false;
    for (let i = 0; i < firstLine.length; i++) {
      const ch = firstLine[i]!;
      if (ch === '"') inQuotes = !inQuotes;
      else if (!inQuotes && ch === candidate) count++;
    }
    if (count > bestCount) {
      best = candidate;
      bestCount = count;
    }
  }
  return best;
}

function parseDelimited(text: string, delimiter: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let inQuotes = false;
  const pushRow = () => {
    row.push(field);
    field = '';
    if (row.some((v) => v.trim().length > 0)) rows.push(row);
    row = [];
  };
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (inQuotes) {
      if (ch === '"') {
        if (text[i + 1] === '"') {
          field += '"';
          i++;
        } else inQuotes = false;
      } else field += ch;
    } else if (ch === '"' && field.length === 0) {
      inQuotes = true;
    } else if (ch === delimiter) {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      pushRow();
    } else field += ch;
  }
  if (inQuotes) throw new StatementFormatError('Unterminated quoted field in CSV');
  if (field.length > 0 || row.length > 0) pushRow();
  return rows;
}

// ---------------------------------------------------------------------------------------------
// JSON

function parseJsonStatement(content: string, context: ParseContext): StatementEntryInput[] {
  let parsed: unknown;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    throw new StatementFormatError(`The statement is not valid JSON: ${err instanceof Error ? err.message : String(err)}`);
  }
  const records = statementRecords(parsed);
  return records.map((record, index) => {
    const line = index + 1;
    const values = flattenValues(record);
    return mapEntry(values, { ...record, _line: line }, line, context);
  });
}

function statementRecords(parsed: unknown): Record<string, unknown>[] {
  if (Array.isArray(parsed)) {
    return parsed.map((r, i) => {
      if (!isRecord(r)) throw new StatementFormatError(`line ${i + 1}: statement entry must be a JSON object`, i + 1);
      return r;
    });
  }
  if (!isRecord(parsed)) throw new StatementFormatError('The JSON statement must be an array or an object');
  for (const key of ['entries', 'transactions', 'records', 'data', 'results', 'items']) {
    const candidate = parsed[key];
    if (Array.isArray(candidate)) return statementRecords(candidate);
  }
  throw new StatementFormatError('The JSON statement has no entries/transactions/records/data array');
}

function flattenValues(value: Record<string, unknown>): Record<string, string> {
  const out: Record<string, string> = {};
  const walk = (node: unknown, depth: number, key: string) => {
    if (node === null || node === undefined) return;
    if (typeof node === 'object') {
      if (depth > 3 || Array.isArray(node)) return;
      for (const [k, v] of Object.entries(node as Record<string, unknown>)) walk(v, depth + 1, k);
      return;
    }
    const normalized = normalizeLabel(key);
    if (normalized && !(normalized in out)) out[normalized] = String(node);
  };
  for (const [k, v] of Object.entries(value)) walk(v, 0, k);
  return out;
}

// ---------------------------------------------------------------------------------------------
// Shared row mapping

const ALIASES = {
  operator_reference: [
    'operator reference',
    'operatorref',
    'operator ref',
    'financial transaction id',
    'financialtransactionid',
    'financial transaction',
    'transaction id',
    'transactionid',
    'transaction',
    'txn id',
    'txnid',
    'txn reference',
    'receipt number',
    'receiptnumber',
    'receipt',
    'transaction reference',
    'transactionreference',
    'external transaction id',
    'id transaction',
    'id',
  ],
  reference: [
    'merchant reference',
    'merchantreference',
    'reference marchand',
    'reference',
    'external id',
    'externalid',
    'external reference',
    'externalreference',
    'merchant id',
    'merchantid',
    'client reference',
    'clientreference',
    'order id',
    'orderid',
    'invoice id',
    'invoiceid',
    'invoice number',
    'reference commande',
    'commande',
  ],
  payment_reference: [
    'payment reference',
    'paymentreference',
    'reference paiement',
    'original reference',
    'originalreference',
    'original transaction id',
    'originaltransactionid',
    'original receipt',
    'originalreceipt',
    'related reference',
    'relatedreference',
    'refund of',
    'refundof',
    'paiement initial',
  ],
  kind: ['transaction type', 'transactiontype', 'operation type', 'operationtype', 'type operation', 'type', 'kind', 'operation'],
  status: ['transaction status', 'transactionstatus', 'statut transaction', 'status', 'statut', 'state', 'outcome', 'result', 'etat'],
  amount_minor: ['amount minor', 'amountminor', 'montant mineur'],
  amount: ['amount', 'montant', 'value', 'transaction amount', 'transactionamount', 'amount major', 'amountmajor'],
  currency: ['currency code', 'currencycode', 'currency', 'devise', 'ccy'],
  occurred_at: [
    'transaction date',
    'transactiondate',
    'date transaction',
    'date operation',
    'occurred at',
    'occurredat',
    'created at',
    'createdat',
    'timestamp',
    'datetime',
    'date',
    'time',
  ],
  phone: [
    'payer msisdn',
    'payermsisdn',
    'customer phone',
    'customerphone',
    'phone number',
    'phonenumber',
    'counterparty phone',
    'counterpartyphone',
    'msisdn',
    'telephone',
    'phone',
    'numero',
  ],
  fee: ['transaction fee', 'transactionfee', 'fees', 'fee', 'frais', 'charges', 'charge'],
};

type AliasKey = keyof typeof ALIASES;

function pick(values: Record<string, string>, key: AliasKey): string {
  for (const alias of ALIASES[key]) {
    const value = values[normalizeLabel(alias)];
    if (value !== undefined && value.trim().length > 0) return value.trim();
  }
  return '';
}

function mapEntry(values: Record<string, string>, raw: Record<string, unknown>, line: number, context: ParseContext): StatementEntryInput {
  const statusRaw = pick(values, 'status');
  if (!statusRaw) throw new StatementFormatError(`line ${line}: missing status`, line, 'status');
  const status = normalizeStatus(statusRaw, line);

  const kindRaw = pick(values, 'kind');
  const kind = normalizeKind(kindRaw, line);

  let currencyRaw = pick(values, 'currency').toUpperCase();
  if (!currencyRaw && context.defaultCurrency) currencyRaw = context.defaultCurrency;
  if (!currencyRaw) throw new StatementFormatError(`line ${line}: missing currency`, line, 'currency');
  if (!isCurrency(currencyRaw)) throw new StatementFormatError(`line ${line}: unknown currency "${currencyRaw}"`, line, 'currency');
  const currency = currencyRaw;

  const amountMinorRaw = pick(values, 'amount_minor');
  const amountMajorRaw = pick(values, 'amount');
  if (!amountMinorRaw && !amountMajorRaw) throw new StatementFormatError(`line ${line}: missing amount`, line, 'amount');
  let amount: number;
  if (amountMinorRaw) amount = parseMinorInteger(amountMinorRaw, line, 'amount_minor');
  else amount = context.amountUnit === 'minor'
    ? parseMinorInteger(amountMajorRaw, line, 'amount')
    : parseMajorAmountToMinor(amountMajorRaw, currency, line, 'amount');
  if (amount < 0) {
    if (kind !== 'refund') throw new StatementFormatError(`line ${line}: a ${kind} amount cannot be negative`, line, 'amount');
    amount = -amount;
  }
  if (amount === 0) throw new StatementFormatError(`line ${line}: amount must be positive`, line, 'amount');

  const dateRaw = pick(values, 'occurred_at');
  if (!dateRaw) throw new StatementFormatError(`line ${line}: missing date`, line, 'date');
  const occurred_at = parseStatementDate(dateRaw, context.timezone, line);

  const feeRaw = pick(values, 'fee');
  const fee = feeRaw ? Math.abs(parseMajorAmountToMinor(feeRaw, currency, line, 'fee')) : null;

  return {
    kind,
    status,
    amount,
    currency,
    occurred_at,
    operator_reference: nullable(pick(values, 'operator_reference')),
    reference: nullable(pick(values, 'reference')),
    payment_reference: nullable(pick(values, 'payment_reference')),
    phone: nullable(pick(values, 'phone')),
    fee,
    line,
    raw,
  };
}

// ---------------------------------------------------------------------------------------------
// Normalization of labels, statuses, kinds, amounts and dates

export function normalizeLabel(value: string): string {
  return value
    .normalize('NFD')
    .replace(/\p{Diacritic}/gu, '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();
}

function normalizeStatus(raw: string, line: number): TransactionStatus {
  const s = normalizeLabel(raw);
  const succeeded = new Set(['succeeded', 'success', 'successful', 'completed', 'complete', 'paid', 'settled', 'reussi', 'reussie', 'succes', 'confirme', 'confirmee', 'paye', 'payee', 'regle', 'reglee', 'ok']);
  const failed = new Set(['failed', 'failure', 'fail', 'rejected', 'declined', 'decline', 'cancelled', 'canceled', 'annule', 'annulee', 'echoue', 'echouee', 'echec', 'refuse', 'refusee', 'error', 'unsuccessful', 'not successful']);
  const pending = new Set(['pending', 'processing', 'initiated', 'in progress', 'en attente', 'en cours', 'initie', 'initiee', 'nouveau', 'created']);
  const expired = new Set(['expired', 'expire', 'expiree', 'timeout', 'timed out', 'time out', 'expiration']);
  if (succeeded.has(s)) return 'succeeded';
  if (failed.has(s)) return 'failed';
  if (pending.has(s)) return 'pending';
  if (expired.has(s)) return 'expired';
  throw new StatementFormatError(`line ${line}: unknown status "${raw}"`, line, 'status');
}

function normalizeKind(raw: string, line: number): TransactionKind {
  const k = normalizeLabel(raw);
  if (!k) return 'payment';
  const payment = new Set(['payment', 'paiement', 'collection', 'collect', 'payin', 'pay in', 'paybill', 'pay bill', 'buy goods', 'buygoods', 'stk push', 'stkpush', 'charge', 'achat', 'deposit', 'encaissement', 'marchand']);
  const payout = new Set(['payout', 'disbursement', 'b2c', 'transfer', 'transfert', 'cashout', 'cash out', 'retrait', 'decaissement', 'send money', 'sendmoney']);
  const refund = new Set(['refund', 'remboursement', 'reversal', 'reversement', 'retour', 'refund payment', 'refundpayment', 'reverse']);
  if (payment.has(k)) return 'payment';
  if (payout.has(k)) return 'payout';
  if (refund.has(k)) return 'refund';
  throw new StatementFormatError(`line ${line}: unknown transaction type "${raw}"`, line, 'type');
}

function parseMinorInteger(raw: string, line: number, field: string): number {
  const cleaned = raw.replace(/[\s\u00a0\u202f']/g, '');
  if (!/^[+-]?\d+$/.test(cleaned)) throw new StatementFormatError(`line ${line}: ${field} must be an integer in minor units`, line, field);
  const value = Number(cleaned);
  if (!Number.isSafeInteger(value)) throw new StatementFormatError(`line ${line}: ${field} is too large`, line, field);
  return value;
}

/**
 * "15 000,50" in major units to 1500050 minor units (for a currency with 2 decimals). Never
 * uses floating point: separators are classified, then digits are combined with BigInt. A
 * trailing fraction that is not representable in the currency (e.g. 1.234 XAF) is refused.
 */
export function parseMajorAmountToMinor(raw: string, currency: Currency, line = 0, field = 'amount'): number {
  let cleaned = raw
    .replace(/[\u00a0\u202f\s']/g, '')
    .replace(/^[A-Za-z]{2,5}/, '')
    .replace(/[A-Za-z]{2,5}$/, '')
    .replace(/[^\d.,+-]/g, '');
  if (!cleaned) throw new StatementFormatError(`line ${line}: ${field} is empty`, line, field);
  let sign = 1;
  if (cleaned.startsWith('-')) {
    sign = -1;
    cleaned = cleaned.slice(1);
  } else if (cleaned.startsWith('+')) cleaned = cleaned.slice(1);
  if (!cleaned || !/^\d[\d.,]*$/.test(cleaned))
    throw new StatementFormatError(`line ${line}: ${field} is not a valid amount ("${raw}")`, line, field);

  const lastComma = cleaned.lastIndexOf(',');
  const lastDot = cleaned.lastIndexOf('.');
  const minorDigits = minorDigitsOf(currency);
  let decimalSeparator: string | null = null;
  if (lastComma >= 0 && lastDot >= 0) decimalSeparator = lastComma > lastDot ? ',' : '.';
  else if (lastComma >= 0 || lastDot >= 0) {
    const sep = lastComma >= 0 ? ',' : '.';
    const parts = cleaned.split(sep);
    const after = parts[parts.length - 1]!.length;
    if (parts.length === 2) {
      if (after === 3) decimalSeparator = null;
      else if (after >= 1 && after <= 2) decimalSeparator = sep;
      else if (after <= minorDigits || after > 3) decimalSeparator = sep;
    }
  }

  let integerPart: string;
  let fractionPart = '';
  if (decimalSeparator) {
    const cut = cleaned.lastIndexOf(decimalSeparator);
    integerPart = cleaned.slice(0, cut).replace(/[.,]/g, '');
    fractionPart = cleaned.slice(cut + 1).replace(/[.,]/g, '');
  } else integerPart = cleaned.replace(/[.,]/g, '');
  if (!integerPart) integerPart = '0';
  if (fractionPart.length > minorDigits) {
    const extra = fractionPart.slice(minorDigits);
    if (/^0+$/.test(extra)) fractionPart = fractionPart.slice(0, minorDigits);
    else
      throw new StatementFormatError(
        `line ${line}: ${field} has more than ${minorDigits} decimal place(s) for ${currency} ("${raw}")`,
        line,
        field,
      );
  }
  fractionPart = fractionPart.padEnd(minorDigits, '0');
  const digits = `${integerPart}${fractionPart}`.replace(/^0+(?=\d)/, '');
  let value: bigint;
  try {
    value = BigInt(digits);
  } catch {
    throw new StatementFormatError(`line ${line}: ${field} is not a valid amount ("${raw}")`, line, field);
  }
  const signed = value * BigInt(sign);
  const result = Number(signed);
  if (!Number.isSafeInteger(result)) throw new StatementFormatError(`line ${line}: ${field} is too large ("${raw}")`, line, field);
  return result;
}

function minorDigitsOf(currency: string): number {
  return (MINOR_UNITS as Record<string, number>)[currency] ?? 2;
}

/**
 * Accepts ISO 8601 with or without an offset, `YYYY-MM-DD HH:mm:ss`, `DD/MM/YYYY HH:mm[:ss]`,
 * epoch seconds/milliseconds and zone-less dates interpreted in `timezone`.
 */
export function parseStatementDate(raw: string, timezone = 'UTC', line = 0): string {
  const value = raw.trim();
  if (!value) throw new StatementFormatError(`line ${line}: missing date`, line, 'date');

  if (/^\d{10,13}$/.test(value)) {
    const n = Number(value);
    const ms = value.length <= 10 ? n * 1000 : n;
    const d = new Date(ms);
    if (!Number.isNaN(d.getTime())) return d.toISOString();
  }

  const iso = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2})(?::(\d{2})(?:\.(\d{1,9}))?)?)?(Z|[+-]\d{2}:?\d{2})?$/.exec(value);
  const french = /^(\d{2})\/(\d{2})\/(\d{4})(?:[ T](\d{2}):(\d{2})(?::(\d{2}))?)?$/.exec(value);
  if (!iso && !french) {
    // Strings with an explicit zone or a known textual form can go through Date.parse.
    if (/(?:GMT|UTC|Z|[+-]\d{2}:?\d{2})\)?$/i.test(value)) {
      const parsed = new Date(value);
      if (!Number.isNaN(parsed.getTime())) return parsed.toISOString();
    }
    throw new StatementFormatError(`line ${line}: cannot parse date "${raw}"`, line, 'date');
  }

  const year = Number(iso ? iso[1] : french![3]);
  const month = Number(iso ? iso[2] : french![2]);
  const day = Number(iso ? iso[3] : french![1]);
  const hour = Number((iso ? iso[4] : french![4]) ?? '0');
  const minute = Number((iso ? iso[5] : french![5]) ?? '0');
  const second = Number((iso ? iso[6] : french![6]) ?? '0');
  const millis = iso?.[7] ? Number(iso[7].slice(0, 3).padEnd(3, '0')) : 0;
  const zone = iso?.[8];
  validateWallTime(year, month, day, hour, minute, second, line);
  const base = Date.UTC(year, month - 1, day, hour, minute, second, millis);
  if (zone) {
    if (/^Z$/i.test(zone)) return new Date(base).toISOString();
    const m = /^([+-])(\d{2}):?(\d{2})$/.exec(zone)!;
    const sign = m[1] === '-' ? -1 : 1;
    const minutes = Number(m[2]) * 60 + Number(m[3]);
    return new Date(base - sign * minutes * 60_000).toISOString();
  }
  const firstGuess = base - zoneOffsetMs(new Date(base), timezone, line);
  const refined = base - zoneOffsetMs(new Date(firstGuess), timezone, line);
  return new Date(refined).toISOString();
}

function validateWallTime(year: number, month: number, day: number, hour: number, minute: number, second: number, line: number) {
  if (month < 1 || month > 12 || day < 1 || day > 31 || hour > 23 || minute > 59 || second > 59)
    throw new StatementFormatError(`line ${line}: invalid date component in "${year}-${month}-${day} ${hour}:${minute}:${second}"`, line, 'date');
  const check = new Date(Date.UTC(year, month - 1, day));
  if (check.getUTCFullYear() !== year || check.getUTCMonth() !== month - 1 || check.getUTCDate() !== day)
    throw new StatementFormatError(`line ${line}: date does not exist (${year}-${month}-${day})`, line, 'date');
}

const zoneFormatters = new Map<string, Intl.DateTimeFormat>();

function zoneOffsetMs(date: Date, timezone: string, line: number): number {
  let formatter = zoneFormatters.get(timezone);
  if (!formatter) {
    try {
      formatter = new Intl.DateTimeFormat('en-US', {
        timeZone: timezone,
        hourCycle: 'h23',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
      });
    } catch {
      throw new StatementFormatError(`line ${line}: unknown time zone "${timezone}"`, line, 'timezone');
    }
    zoneFormatters.set(timezone, formatter);
  }
  const parts: Record<string, string> = {};
  for (const p of formatter.formatToParts(date)) if (p.type !== 'literal') parts[p.type] = p.value;
  const asUtc = Date.UTC(
    Number(parts.year),
    Number(parts.month) - 1,
    Number(parts.day),
    Number(parts.hour === '24' ? '0' : parts.hour),
    Number(parts.minute),
    Number(parts.second),
  );
  return asUtc - Math.floor(date.getTime() / 1000) * 1000;
}

// ---------------------------------------------------------------------------------------------
// Small helpers

function nullable(value: string): string | null {
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function optionalText(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 ? trimmed : null;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function fail(message: string, line: number, field: string): never {
  throw new StatementFormatError(`line ${line}: ${message}`, line, field);
}
