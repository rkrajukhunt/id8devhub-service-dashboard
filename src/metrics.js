// Numbers for the page, computed from cleaned rows.

// A service is flagged when its recent window is this much worse than the
// window before it. Both windows are the same length (7 days when there is
// enough data) so weekday/weekend mix is the same on both sides.
export const THRESHOLDS = {
  errorRateRatio: 1.5, // recent error rate >= 1.5x the previous window
  errorRateMinRise: 0.001, // ...and at least +0.1 percentage points
  p95Ratio: 1.25, // recent median p95 >= 1.25x the previous window
  criticalErrorRateRatio: 2,
  criticalP95Ratio: 1.5,
};

const MAX_WINDOW = 7;

export function median(values) {
  const v = values.filter((x) => x != null).sort((a, b) => a - b);
  if (!v.length) return null;
  const mid = Math.floor(v.length / 2);
  return v.length % 2 ? v[mid] : (v[mid - 1] + v[mid]) / 2;
}

export function aggregate(rows) {
  let requests = 0;
  let errors = 0;
  let cost = 0;
  let costedRequests = 0;
  let costUnknownDays = 0;
  for (const r of rows) {
    requests += r.requests;
    errors += r.errors;
    if (r.cost_usd == null) {
      costUnknownDays += 1;
    } else {
      cost += r.cost_usd;
      costedRequests += r.requests;
    }
  }
  return {
    requests,
    errors,
    error_rate: requests ? errors / requests : null,
    cost_usd: Math.round(cost * 100) / 100,
    // Only rows with a known cost go into the unit cost, so a missing cost
    // doesn't make a service look cheaper than it is.
    cost_per_million: costedRequests ? (cost / costedRequests) * 1e6 : null,
    cost_unknown_days: costUnknownDays,
    p95_median_ms: median(rows.map((r) => r.p95_ms)),
  };
}

const ratio = (now, before) => (now != null && before ? now / before : null);

// Splits the dates in range into "recent" and "previous" windows of equal length.
export function windows(dates) {
  const size = Math.min(MAX_WINDOW, Math.floor(dates.length / 2));
  if (size < 2) return null;
  return {
    size,
    recent: dates.slice(-size),
    previous: dates.slice(-2 * size, -size),
  };
}

export function trend(rows, win) {
  if (!win) return null;
  const recentSet = new Set(win.recent);
  const previousSet = new Set(win.previous);
  const recent = aggregate(rows.filter((r) => recentSet.has(r.date)));
  const previous = aggregate(rows.filter((r) => previousSet.has(r.date)));
  if (!recent.requests || !previous.requests) return null;

  const errorRateRatio = ratio(recent.error_rate, previous.error_rate);
  const p95Ratio = ratio(recent.p95_median_ms, previous.p95_median_ms);
  const errorWorse =
    errorRateRatio != null &&
    errorRateRatio >= THRESHOLDS.errorRateRatio &&
    recent.error_rate - previous.error_rate >= THRESHOLDS.errorRateMinRise;
  const p95Worse = p95Ratio != null && p95Ratio >= THRESHOLDS.p95Ratio;

  let status = 'steady';
  if (errorWorse || p95Worse) {
    const critical =
      (errorWorse && errorRateRatio >= THRESHOLDS.criticalErrorRateRatio) ||
      (p95Worse && p95Ratio >= THRESHOLDS.criticalP95Ratio);
    status = critical ? 'critical' : 'worse';
  }

  return {
    status,
    error_worse: errorWorse,
    p95_worse: p95Worse,
    recent: { error_rate: recent.error_rate, p95_median_ms: recent.p95_median_ms },
    previous: { error_rate: previous.error_rate, p95_median_ms: previous.p95_median_ms },
    error_rate_ratio: errorRateRatio,
    p95_ratio: p95Ratio,
  };
}

// `expected` is how many services should report each day. A day with fewer is
// marked incomplete and its totals are left blank rather than shown too low.
function daily(rows, dates, singleService, expected = 1) {
  const byDate = new Map(dates.map((d) => [d, []]));
  for (const r of rows) byDate.get(r.date)?.push(r);
  return dates.map((date) => {
    const dayRows = byDate.get(date);
    const a = aggregate(dayRows);
    const complete = dayRows.length >= expected;
    return {
      date,
      incomplete: !complete,
      requests: complete ? a.requests : null,
      errors: complete ? a.errors : null,
      error_rate: complete ? a.error_rate : null,
      cost_usd: complete && !a.cost_unknown_days ? a.cost_usd : null,
      // A p95 can't be combined across services, so it's only given for one.
      p95_ms: singleService && dayRows.length ? dayRows[0].p95_ms : null,
    };
  });
}

function describe(service, t, size) {
  const pct = (x) => (x * 100).toFixed(2) + '%';
  const parts = [];
  if (t.error_worse) {
    parts.push(
      `error rate ${pct(t.previous.error_rate)} → ${pct(t.recent.error_rate)} (${t.error_rate_ratio.toFixed(1)}×)`
    );
  }
  if (t.p95_worse) {
    parts.push(
      `p95 ${Math.round(t.previous.p95_median_ms)} ms → ${Math.round(t.recent.p95_median_ms)} ms (${t.p95_ratio.toFixed(1)}×)`
    );
  }
  return `${service}: ${parts.join(', ')} over the last ${size} days vs the ${size} before.`;
}

// filters: { service?: string, from?: 'YYYY-MM-DD', to?: 'YYYY-MM-DD' }
export function summarize(cleaned, filters = {}) {
  const service = filters.service && filters.service !== 'all' ? filters.service.toLowerCase() : null;
  const from = filters.from || cleaned.dates[0];
  const to = filters.to || cleaned.dates[cleaned.dates.length - 1];

  const dates = cleaned.dates.filter((d) => d >= from && d <= to);
  const inRange = cleaned.rows.filter((r) => r.date >= from && r.date <= to);
  const rows = service ? inRange.filter((r) => r.service === service) : inRange;
  const win = windows(dates);

  const services = cleaned.services.map((name) => {
    const own = inRange.filter((r) => r.service === name);
    return {
      service: name,
      region: own[0]?.region ?? null,
      ...aggregate(own),
      trend: trend(own, win),
      error_rate_daily: daily(own, dates, true).map((d) => d.error_rate),
    };
  });

  const order = { critical: 0, worse: 1 };
  const alerts = services
    .filter((s) => s.trend && s.trend.status !== 'steady')
    .filter((s) => !service || s.service === service)
    .sort(
      (a, b) =>
        order[a.trend.status] - order[b.trend.status] ||
        (b.trend.error_rate_ratio ?? 0) - (a.trend.error_rate_ratio ?? 0)
    )
    .map((s) => ({
      service: s.service,
      severity: s.trend.status,
      message: describe(s.service, s.trend, win.size),
    }));

  return {
    filters: { service: service ?? 'all', from, to },
    range: { first: cleaned.dates[0], last: cleaned.dates[cleaned.dates.length - 1], days: dates.length },
    window: win ? { size: win.size, recent_from: win.recent[0], previous_from: win.previous[0] } : null,
    kpis: { ...aggregate(rows), trend: trend(rows, win) },
    alerts,
    services,
    daily: daily(rows, dates, Boolean(service), service ? 1 : cleaned.services.length),
    issues: cleaned.issues.filter(
      (i) => (!i.date || (i.date >= from && i.date <= to)) && (!service || i.service === service)
    ),
  };
}
