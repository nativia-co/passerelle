import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';
import { androidStrings, flutterArb, messages, operators, outputs } from './generate.mjs';

const repo = join(dirname(fileURLToPath(import.meta.url)), '..', '..');
const read = (path) => readFileSync(join(repo, path), 'utf8');
const states = JSON.parse(read('spec/checkout-states.json'));
const openapi = read('spec/openapi.yaml');
const openapiEnum = (name) => {
  const block = new RegExp(`\\n    ${name}:[\\s\\S]*?enum: \\[([^\\]]+)\\]`).exec(openapi);
  return block[1].split(',').map((s) => s.trim());
};

describe('shared contracts (ADR 0011)', () => {
  it('every generated file is up to date (run node tools/codegen/generate.mjs)', () => {
    for (const [path, content] of outputs()) assert.equal(read(path), content, path);
  });

  it('turns ICU placeholders into Android positional arguments and escapes XML', () => {
    const sheet = {
      arbs: { en: { a: "Don't <pay> {total} to {name}" } },
      list: [{ key: 'a', placeholders: ['name', 'total'] }],
    };
    assert.match(androidStrings(sheet, 'en'), /<string name="pas_a">Don\\'t &lt;pay&gt; %2\$s to %1\$s<\/string>/);
  });

  it('drops only our x- extensions from the Flutter ARB', () => {
    const arb = { '@@locale': 'fr', '@@x-description': 'd', a: 'A', '@a': { 'x-android': 'pas_b' }, b: '{n}', '@b': { placeholders: { n: {} }, 'x-platforms': ['flutter'] } };
    assert.deepEqual(JSON.parse(flutterArb(arb)), { '@@locale': 'fr', a: 'A', b: '{n}', '@b': { placeholders: { n: {} } } });
  });

  it('operators: the same ids as the OpenAPI spec, colours from the tokens', () => {
    assert.deepEqual(
      operators().map((o) => o.id),
      openapiEnum('Operator'),
    );
    for (const o of operators()) assert.match(o.hex, /^#[0-9A-F]{6}$/);
  });

  it('checkout states: every API status has a state, every copy key exists in both languages', () => {
    const statuses = openapiEnum('Status').filter(Boolean);
    assert.deepEqual(statuses.filter((s) => !states.states.some((x) => x.status === s)), []);
    const keys = { web: messages('web-checkout').list.map((m) => m.key), mobile: messages('payment-sheet').list.map((m) => m.key) };
    for (const state of states.states) {
      for (const platform of ['web', 'mobile']) {
        for (const key of state.copy[platform] ?? []) assert.ok(keys[platform].includes(key), `${state.id}: ${platform} key ${key} is missing`);
      }
    }
    for (const [name, fixture] of Object.entries(states.fixtures)) {
      const full = { ...states.fixtures[fixture.$extends], ...fixture };
      if (states.states.some((s) => s.id === name)) assert.equal(full.status, name, `fixture ${name}`);
      assert.ok(openapiEnum('Operator').includes(full.operator), `fixture ${name}: operator`);
    }
  });
});
