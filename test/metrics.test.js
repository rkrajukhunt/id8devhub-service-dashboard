import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { cleanRows } from '../src/clean.js';
import { aggregate, summarize, windows } from '../src/metrics.js';

const day = (n) => `2026-10-${String(n).padStart(2, '0')}`;

// 14 days for one service; `shape(dayNumber)` overrides fields per day.
function series(service, shape = () => ({})) {
  return Array.from({ length: 14 }, (_, i) => ({
    date: day(i + 1),
    service,
    region: 'r',
    requests: 10000,
    errors: 50,
    p95_ms: 100,
    cost_usd: 10,
    ...shape(i + 1),
  }));
}

test('aggregate: error rate is errors over requests; unknown cost is left out of unit cost', () => {
  const a = aggregate([
    { requests: 1000, errors: 10, p95_ms: 100, cost_usd: 2 },
    { requests: 3000, errors: 30, p95_ms: null, cost_usd: null },
  ]);
  assert.equal(a.requests, 4000);
  assert.equal(a.error_rate, 0.01);
  assert.equal(a.cost_usd, 2);
  assert.equal(a.cost_per_million, 2000); // $2 per 1,000 requests, not per 4,000
  assert.equal(a.cost_unknown_days, 1);
  assert.equal(a.p95_median_ms, 100);
});

test('windows: equal halves, capped at 7 days, none when the range is too short', () => {
  const dates = Array.from({ length: 30 }, (_, i) => day(i + 1));
  assert.deepEqual(windows(dates).recent, dates.slice(23));
  assert.deepEqual(windows(dates).previous, dates.slice(16, 23));
  assert.equal(windows(dates.slice(0, 6)).size, 3);
  assert.equal(windows(dates.slice(0, 3)), null);
});

test('a service whose errors triple is flagged; a steady one is not', () => {
  const cleaned = cleanRows([
    ...series('steady'),
    ...series('failing', (d) => (d > 7 ? { errors: 150 } : {})),
  ]);
  const s = summarize(cleaned);
  assert.deepEqual(s.alerts.map((a) => [a.service, a.severity]), [['failing', 'critical']]);
  assert.equal(s.services.find((x) => x.service === 'steady').trend.status, 'steady');
});

test('a service that only gets slower is flagged on latency alone', () => {
  const cleaned = cleanRows(series('slow', (d) => (d > 7 ? { p95_ms: 130 } : {})));
  const [alert] = summarize(cleaned).alerts;
  assert.equal(alert.severity, 'worse');
  assert.match(alert.message, /p95 100 ms → 130 ms/);
});

test('filters narrow the totals by service and date', () => {
  const cleaned = cleanRows([...series('a'), ...series('b')]);
  assert.equal(summarize(cleaned).kpis.requests, 280000);
  assert.equal(summarize(cleaned, { service: 'a' }).kpis.requests, 140000);
  const ranged = summarize(cleaned, { service: 'a', from: day(1), to: day(2) });
  assert.equal(ranged.kpis.requests, 20000);
  assert.equal(ranged.daily.length, 2);
});

test('a day with a service missing is left blank in the all-services totals', () => {
  const cleaned = cleanRows([...series('a'), ...series('b').filter((r) => r.date !== day(5))]);
  const d = summarize(cleaned).daily.find((x) => x.date === day(5));
  assert.equal(d.incomplete, true);
  assert.equal(d.requests, null);
  assert.equal(summarize(cleaned, { service: 'a' }).daily.find((x) => x.date === day(5)).requests, 10000);
});

test('the shipped dataset: search is the one service getting worse', () => {
  const raw = JSON.parse(readFileSync(new URL('../data/service-usage.json', import.meta.url), 'utf8'));
  const s = summarize(cleanRows(raw));
  assert.deepEqual(s.alerts.map((a) => a.service), ['search']);
  assert.equal(s.alerts[0].severity, 'critical');
});
