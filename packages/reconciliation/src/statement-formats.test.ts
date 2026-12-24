import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import {
  listStatementFormats,
  normalizeStatementEntry,
  parseMajorAmountToMinor,
  parseStatement,
  parseStatementDate,
  StatementFormatError,
} from './statement-formats.js';

describe('statement amount parsing', () => {
  test('reads major units exactly, with either separator convention', () => {
    assert.equal(parseMajorAmountToMinor('15 000,50', 'KES'), 1500050);
    assert.equal(parseMajorAmountToMinor('1,234.56', 'KES'), 123456);
    assert.equal(parseMajorAmountToMinor('1.234,56', 'KES'), 123456);
    assert.equal(parseMajorAmountToMinor('1500.00', 'KES'), 150000);
    assert.equal(parseMajorAmountToMinor('1500', 'XAF'), 1500);
    assert.equal(parseMajorAmountToMinor('15,000', 'XAF'), 15000);
    assert.equal(parseMajorAmountToMinor('1 500,00', 'XAF'), 1500);
    assert.equal(parseMajorAmountToMinor('1,234', 'KES'), 123400);
    assert.equal(parseMajorAmountToMinor('1 500 XAF', 'XAF'), 1500);
    assert.equal(parseMajorAmountToMinor('EUR 12,50', 'EUR'), 1250);
  });

  test('refuses a fraction the currency cannot represent', () => {
    assert.throws(() => parseMajorAmountToMinor('1500.5', 'XAF'), /decimal place/);
    assert.throws(() => parseMajorAmountToMinor('abc', 'XAF'), /amount is empty/);
  });
});

describe('statement dates', () => {
  test('reads ISO, local wall times in a named zone, French dates and epochs', () => {
    assert.equal(parseStatementDate('2026-12-20T12:30:00Z'), '2026-12-20T12:30:00.000Z');
    assert.equal(parseStatementDate('2026-12-20 12:30:00', 'Africa/Douala'), '2026-12-20T11:30:00.000Z');
    assert.equal(parseStatementDate('20/12/2026 13:05'), '2026-12-20T13:05:00.000Z');
    assert.equal(parseStatementDate('2026-12-20T14:30:00+02:00'), '2026-12-20T12:30:00.000Z');
    assert.equal(parseStatementDate('1797774600'), new Date(1797774600 * 1000).toISOString());
  });

  test('rejects a date that does not exist', () => {
    assert.throws(() => parseStatementDate('31/02/2026 10:00'), /does not exist/);
    assert.throws(() => parseStatementDate('not a date'), /cannot parse date/);
  });
});

describe('operator statement formats', () => {
  test('lists the heterogeneous adapters', () => {
    const formats = listStatementFormats();
    assert.deepEqual(
      formats.map((f) => f.id),
      ['mtn_momo_csv', 'orange_money_csv', 'wave_json', 'mpesa_csv', 'generic_csv', 'generic_json', 'normalized_json'],
    );
    for (const f of formats) assert.ok(f.label.length > 0 && f.description.length > 0);
  });

  test('MTN MoMo CSV: semicolons, thousands separator, financial transaction id', () => {
    const csv = [
      'Transaction ID;Financial Transaction ID;External ID;Amount;Currency;Payer MSISDN;Status;Date;Reference;Type',
      'MP2612200001;900000000001;CMD-1042;15,000;XAF;+237670000123;SUCCESSFUL;2026-12-20 12:30:00;CMD-1042;PAYMENT',
    ].join('\n');
    const [entry] = parseStatement('mtn_momo_csv', csv);
    assert.ok(entry);
    assert.equal(entry.operator_reference, '900000000001');
    assert.equal(entry.reference, 'CMD-1042');
    assert.equal(entry.amount, 15000);
    assert.equal(entry.currency, 'XAF');
    assert.equal(entry.kind, 'payment');
    assert.equal(entry.status, 'succeeded');
    assert.equal(entry.occurred_at, '2026-12-20T12:30:00.000Z');
    assert.equal(entry.phone, '+237670000123');
    assert.equal(entry.line, 2);
    assert.equal(entry.raw?.Transaction_ID, undefined);
    assert.equal((entry.raw as Record<string, string>)['Financial Transaction ID'], '900000000001');
  });

  test('Orange Money CSV: French headers, comma decimals, DD/MM/YYYY dates', () => {
    const csv =
      'ID transaction;Référence marchand;Type;Montant;Devise;Statut;Date;MSISDN;Référence paiement\n' +
      'OM-777;INV-77;PAIEMENT;7 500,00;XAF;RÉUSSI;20/12/2026 13:05;+237699000111;OM-OLD';
    const [entry] = parseStatement('orange_money_csv', csv);
    assert.ok(entry);
    assert.equal(entry.operator_reference, 'OM-777');
    assert.equal(entry.reference, 'INV-77');
    assert.equal(entry.payment_reference, 'OM-OLD');
    assert.equal(entry.amount, 7500);
    assert.equal(entry.status, 'succeeded');
    assert.equal(entry.kind, 'payment');
    assert.equal(entry.occurred_at, '2026-12-20T13:05:00.000Z');
  });

  test('Wave JSON: wrapped transaction list, client reference and counterparty phone', () => {
    const json = JSON.stringify({
      transactions: [
        {
          id: 'wave_123',
          client_reference: 'CMD-77',
          amount: '7500',
          currency: 'XOF',
          status: 'succeeded',
          timestamp: '2026-12-20T12:30:00Z',
          type: 'payment',
          counterparty_phone: '+221770000123',
        },
      ],
    });
    const [entry] = parseStatement('wave_json', json);
    assert.ok(entry);
    assert.equal(entry.operator_reference, 'wave_123');
    assert.equal(entry.reference, 'CMD-77');
    assert.equal(entry.amount, 7500);
    assert.equal(entry.phone, '+221770000123');
    assert.equal(entry.status, 'succeeded');
  });

  test('M-Pesa CSV: KES defaults to two decimals', () => {
    const csv =
      'Receipt Number,Merchant Request ID,Amount,Currency,Transaction Date,Phone Number,Status,Transaction Type,Reference\n' +
      'UHD1234567,merchant-77,1500.00,KES,2026-12-20 12:30:00,+254700000123,COMPLETED,Pay Bill,INV-77';
    const [entry] = parseStatement('mpesa_csv', csv);
    assert.ok(entry);
    assert.equal(entry.operator_reference, 'UHD1234567');
    assert.equal(entry.reference, 'INV-77');
    assert.equal(entry.amount, 150000);
    assert.equal(entry.currency, 'KES');
    assert.equal(entry.status, 'succeeded');
    assert.equal(entry.kind, 'payment');
  });

  test('generic CSV: flexible aliases, quoted delimiters and a status in another language', () => {
    const csv = [
      'transaction_id;reference;type;status;amount;currency;date;phone',
      'OP-1;"CMD;1";refund;échoué;2 000,00;XAF;2026-12-20T12:00:00Z;+237670000123',
      'OP-2;CMD-2;payout;RÉUSSI;500;XAF;2026-12-20T13:00:00Z;+237670000124',
    ].join('\n');
    const entries = parseStatement('generic_csv', csv);
    assert.equal(entries.length, 2);
    assert.equal(entries[0]!.reference, 'CMD;1');
    assert.equal(entries[0]!.kind, 'refund');
    assert.equal(entries[0]!.status, 'failed');
    assert.equal(entries[0]!.amount, 2000);
    assert.equal(entries[1]!.kind, 'payout');
    assert.equal(entries[1]!.status, 'succeeded');
    assert.equal(entries[1]!.amount, 500);
  });

  test('generic JSON: nested record, amount_minor and duplicate notification', () => {
    const json = JSON.stringify({
      data: [
        {
          transaction: { id: 'OP-5' },
          external_id: 'REF-5',
          amount_minor: '1200',
          currency: 'XAF',
          state: 'pending',
          created_at: '2026-12-20T12:00:00Z',
          customer_phone: '+237670000125',
        },
      ],
    });
    const [entry] = parseStatement('generic_json', json);
    assert.ok(entry);
    assert.equal(entry.operator_reference, 'OP-5');
    assert.equal(entry.reference, 'REF-5');
    assert.equal(entry.amount, 1200);
    assert.equal(entry.status, 'pending');
    assert.equal(entry.phone, '+237670000125');
  });

  test('a malformed row fails at its line with the field name, never silently', () => {
    const csv = 'transaction_id,reference,type,status,amount,currency,date\nOP-1,CMD-1,payment,maybe,1000,XAF,2026-12-20T12:00:00Z';
    assert.throws(
      () => parseStatement('generic_csv', csv),
      (err: unknown) => err instanceof StatementFormatError && err.line === 2 && err.field === 'status' && /unknown status/.test(err.message),
    );
    assert.throws(() => parseStatement('generic_csv', 'a,b\n1,2'), /missing status/);
    assert.throws(() => parseStatement('generic_json', '{oops'), /not valid JSON/);
    assert.throws(() => parseStatement('nope', 'x'), /Unknown statement format/);
    assert.throws(() => parseStatement('normalized_json', '[]'), /entries/);
  });

  test('normalizes already-parsed entries and validates them', () => {
    const entry = normalizeStatementEntry(
      {
        kind: 'payment',
        status: 'succeeded',
        amount: 1000,
        currency: 'XAF',
        occurred_at: '2026-12-20T12:00:00Z',
        operator_reference: ' OP-1 ',
        reference: ' CMD-1 ',
      },
      3,
    );
    assert.equal(entry.operator_reference, 'OP-1');
    assert.equal(entry.reference, 'CMD-1');
    assert.equal(entry.line, 3);
    assert.equal(entry.kind, 'payment');
    assert.throws(() => normalizeStatementEntry({ status: 'succeeded', amount: 1.5, currency: 'XAF', occurred_at: '2026-12-20T12:00:00Z' }, 1), /positive integer/);
    assert.throws(() => normalizeStatementEntry({ status: 'nope', amount: 1, currency: 'XAF', occurred_at: '2026-12-20T12:00:00Z' }, 1), /unknown status/);
    assert.throws(() => normalizeStatementEntry({ status: 'succeeded', amount: 1, currency: 'ZZZ', occurred_at: '2026-12-20T12:00:00Z' }, 1), /currency/);
  });
});
