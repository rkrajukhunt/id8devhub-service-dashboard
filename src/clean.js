// Turns the raw usage rows into rows the rest of the app can trust,
// and keeps a list of everything it changed so the page can show it.
//
// Rules, in order:
//   1. Service names are trimmed and lower-cased ("Payments-API" -> "payments-api").
//   2. Rows with an unusable date, request count or error count are dropped.
//   3. A negative cost is treated as unknown (null). The row is kept.
//   4. A missing p95 stays null. The row is kept.
//   5. Two rows for the same service and day:
//        - identical values  -> keep one
//        - different values  -> keep the one whose name was already clean and
//                               set the other aside (never summed, never guessed)
//   6. Rows are sorted by date, then service.
//   7. Days where a service has no row are reported as gaps.

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function isValidDate(s) {
  if (typeof s !== 'string' || !DATE_RE.test(s)) return false;
  const d = new Date(s + 'T00:00:00Z');
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === s;
}

const isCount = (n) => Number.isInteger(n) && n >= 0;

function sameValues(a, b) {
  return (
    a.region === b.region &&
    a.requests === b.requests &&
    a.errors === b.errors &&
    a.p95_ms === b.p95_ms &&
    a.cost_usd === b.cost_usd
  );
}

export function cleanRows(raw) {
  const issues = [];
  const add = (type, row, message) =>
    issues.push({ type, date: row?.date ?? null, service: row?.service ?? null, message });

  if (!Array.isArray(raw)) throw new TypeError('Expected an array of usage rows');

  // Steps 1-4: fix or drop each row on its own.
  const candidates = [];
  for (const input of raw) {
    if (!input || typeof input !== 'object') {
      add('dropped_row', null, 'Row is not an object; dropped.');
      continue;
    }
    const rawName = typeof input.service === 'string' ? input.service : '';
    const service = rawName.trim().toLowerCase();
    const row = {
      date: input.date,
      service,
      region: typeof input.region === 'string' ? input.region.trim().toLowerCase() : null,
      requests: input.requests,
      errors: input.errors,
      p95_ms: input.p95_ms,
      cost_usd: input.cost_usd,
    };
    const renamed = rawName !== service;

    if (!service || !isValidDate(row.date)) {
      add('dropped_row', row, 'Missing service name or invalid date; row dropped.');
      continue;
    }
    if (!isCount(row.requests) || !isCount(row.errors) || row.errors > row.requests) {
      add('dropped_row', row, 'Request or error count is not usable; row dropped.');
      continue;
    }
    if (typeof row.cost_usd !== 'number' || !Number.isFinite(row.cost_usd) || row.cost_usd < 0) {
      add(
        'invalid_cost',
        row,
        `Cost was ${JSON.stringify(input.cost_usd)}; treated as unknown and left out of cost totals.`
      );
      row.cost_usd = null;
    }
    if (typeof row.p95_ms !== 'number' || !Number.isFinite(row.p95_ms) || row.p95_ms < 0) {
      add('missing_p95', row, 'No p95 latency for this day; shown as a gap.');
      row.p95_ms = null;
    }
    candidates.push({ row, renamed, rawName });
  }

  // Step 5: one row per service per day.
  const byKey = new Map();
  for (const c of candidates) {
    const key = `${c.row.date}|${c.row.service}`;
    if (!byKey.has(key)) byKey.set(key, []);
    byKey.get(key).push(c);
  }

  const kept = [];
  const setAside = [];
  for (const group of byKey.values()) {
    // Collapse exact repeats first.
    const distinct = [];
    for (const c of group) {
      const twin = distinct.find((d) => sameValues(d.row, c.row));
      if (twin) {
        add('duplicate', c.row, 'Exact duplicate of another row; counted once.');
        // Prefer remembering the clean-named copy.
        if (twin.renamed && !c.renamed) distinct[distinct.indexOf(twin)] = c;
      } else {
        distinct.push(c);
      }
    }

    if (distinct.length === 1) {
      const c = distinct[0];
      if (c.renamed) add('renamed', c.row, `Service name "${c.rawName}" normalised to "${c.row.service}".`);
      kept.push(c.row);
      continue;
    }

    // Different numbers for the same service and day.
    const clean = distinct.filter((c) => !c.renamed);
    if (clean.length === 1) {
      kept.push(clean[0].row);
      for (const c of distinct) if (c !== clean[0]) setAside.push(c);
    } else {
      for (const c of distinct) setAside.push(c);
    }
  }

  // Step 6.
  kept.sort((a, b) => a.date.localeCompare(b.date) || a.service.localeCompare(b.service));

  // Step 7: gaps, measured against every date and service seen in the kept rows.
  const dates = [...new Set(kept.map((r) => r.date))].sort();
  const services = [...new Set(kept.map((r) => r.service))].sort();
  const present = new Set(kept.map((r) => `${r.date}|${r.service}`));
  const gaps = [];
  for (const service of services) {
    for (const date of dates) {
      if (!present.has(`${date}|${service}`)) gaps.push({ date, service });
    }
  }

  for (const c of setAside) {
    const missingThatDay = gaps.filter((g) => g.date === c.row.date).map((g) => g.service);
    const hint = missingThatDay.length
      ? ` ${missingThatDay.join(', ')} has no row that day, so this may be its row under the wrong name.`
      : '';
    add(
      'conflict',
      c.row,
      `Row labelled "${c.rawName}" (${c.row.requests.toLocaleString('en-US')} requests) conflicts with another ` +
        `${c.row.service} row for the same day; set aside and not counted.${hint}`
    );
  }
  for (const g of gaps) add('missing_day', g, 'No usable row for this service on this day.');

  issues.sort((a, b) => (a.date ?? '').localeCompare(b.date ?? '') || a.type.localeCompare(b.type));

  return { rows: kept, issues, dates, services };
}
