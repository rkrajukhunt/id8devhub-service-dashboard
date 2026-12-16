import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanRows } from '../src/clean.js';

const row = (over = {}) => ({
  date: '2026-10-01',
  service: 'search',
  region: 'eu-west-1',
  requests: 1000,
  errors: 10,
  p95_ms: 200,
  cost_usd: 5,
  ...over,
});
const types = (issues) => issues.map((i) => i.type);

test('exact duplicate rows are counted once', () => {
  const { rows, issues } = cleanRows([row(), row()]);
  assert.equal(rows.length, 1);
  assert.deepEqual(types(issues), ['duplicate']);
});

test('a differently-cased name on its own is normalised and kept', () => {
  const { rows, issues } = cleanRows([row({ service: ' Search ' })]);
  assert.equal(rows[0].service, 'search');
  assert.deepEqual(types(issues), ['renamed']);
});

test('a mis-cased row that clashes with a real row is set aside, not summed', () => {
  const { rows, issues } = cleanRows([
    row({ service: 'payments-api', requests: 100 }),
    row({ service: 'Payments-API', requests: 9999 }),
  ]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].requests, 100);
  assert.deepEqual(types(issues), ['conflict']);
});

test('negative cost becomes unknown, missing p95 stays a gap, row is kept', () => {
  const { rows, issues } = cleanRows([row({ cost_usd: -3, p95_ms: null })]);
  assert.equal(rows.length, 1);
  assert.equal(rows[0].cost_usd, null);
  assert.equal(rows[0].p95_ms, null);
  assert.deepEqual(types(issues).sort(), ['invalid_cost', 'missing_p95']);
});

test('rows with unusable counts or dates are dropped', () => {
  const { rows } = cleanRows([
    row({ requests: -1 }),
    row({ errors: 2000 }),
    row({ date: '2026-13-40' }),
    row({ date: '2026-10-02' }),
  ]);
  assert.deepEqual(rows.map((r) => r.date), ['2026-10-02']);
});

test('rows come out sorted and missing days are reported', () => {
  const { rows, issues } = cleanRows([
    row({ date: '2026-10-02', service: 'a' }),
    row({ date: '2026-10-01', service: 'b' }),
    row({ date: '2026-10-01', service: 'a' }),
  ]);
  assert.deepEqual(rows.map((r) => `${r.date} ${r.service}`), ['2026-10-01 a', '2026-10-01 b', '2026-10-02 a']);
  assert.deepEqual(issues.filter((i) => i.type === 'missing_day').map((i) => `${i.date} ${i.service}`), ['2026-10-02 b']);
});

test('the shipped dataset: every known rough edge is caught', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const { rows, issues, services, dates } = cleanRows(raw);

  assert.equal(raw.length, 241);
  assert.equal(rows.length, 239); // one duplicate and one conflicting row removed
  assert.equal(services.length, 8);
  assert.equal(dates.length, 30);
  assert.equal(new Set(rows.map((r) => `${r.date}|${r.service}`)).size, rows.length);
  assert.ok(rows.every((r) => r.cost_usd === null || r.cost_usd >= 0));

  const found = issues.map((i) => `${i.type} ${i.date} ${i.service}`).sort();
  assert.deepEqual(found, [
    'conflict 2026-10-19 payments-api',
    'duplicate 2026-10-12 payments-api',
    'invalid_cost 2026-10-09 search',
    'missing_day 2026-10-19 web-gateway',
    'missing_p95 2026-10-05 media-resize',
    'missing_p95 2026-10-15 auth-api',
  ]);
});
