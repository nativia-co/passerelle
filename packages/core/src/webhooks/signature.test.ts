import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { signPayload, verifySignature } from './signature.js';
import { detectOperator, normalizePhone } from '../domain/phone.js';

describe('webhook signatures', () => {
  const body = '{"id":"evt_1"}';
  it('verifies a valid signature', () => {
    assert.ok(verifySignature(body, signPayload(body, 's3cret'), 's3cret'));
  });
  it('rejects a wrong secret, a modified body or a missing header', () => {
    const h = signPayload(body, 's3cret');
    assert.equal(verifySignature(body, h, 'other'), false);
    assert.equal(verifySignature(body + ' ', h, 's3cret'), false);
    assert.equal(verifySignature(body, undefined, 's3cret'), false);
    assert.equal(verifySignature(body, 't=abc,v1=zz', 's3cret'), false);
  });
  it('rejects old signatures (replay)', () => {
    const old = Math.floor(Date.now() / 1000) - 3600;
    assert.equal(verifySignature(body, signPayload(body, 's', old), 's'), false);
  });
});

describe('phone numbers', () => {
  it('normalizes common formats', () => {
    assert.equal(normalizePhone('+237 6 70-00.00.00'), '+237670000000');
    assert.equal(normalizePhone('00237670000000'), '+237670000000');
    assert.equal(normalizePhone('670000000'), null);
  });
  it('guesses Cameroonian operators', () => {
    assert.equal(detectOperator('+237670000000'), 'mtn_momo');
    assert.equal(detectOperator('+237651000000'), 'mtn_momo');
    assert.equal(detectOperator('+237699000000'), 'orange_money');
    assert.equal(detectOperator('+237686000000'), 'orange_money');
    assert.equal(detectOperator('+237620000000'), null);
    assert.equal(detectOperator('+254712000000'), 'mpesa');
    assert.equal(detectOperator('+254758000000'), 'mpesa');
    assert.equal(detectOperator('+254112000000'), 'mpesa');
    assert.equal(detectOperator('+254733000000'), 'airtel_money');
    assert.equal(detectOperator('+254752000000'), 'airtel_money');
    assert.equal(detectOperator('+254101000000'), 'airtel_money');
    assert.equal(detectOperator('+254770000000'), null);
    assert.equal(detectOperator('+254747000000'), null);
    assert.equal(detectOperator('+221770000000'), null);
  });
});
