const $ = (id) => document.getElementById(id);
const SVG = 'http://www.w3.org/2000/svg';

const fmt = {
  int: (n) => (n == null ? '–' : Math.round(n).toLocaleString('en-US')),
  compact: (n) =>
    n == null ? '–' : new Intl.NumberFormat('en-US', { notation: 'compact', maximumFractionDigits: 1 }).format(n),
  pct: (x) => (x == null ? '–' : (x * 100).toFixed(2) + '%'),
  usd: (n) => (n == null ? '–' : '$' + n.toLocaleString('en-US', { maximumFractionDigits: 0 })),
  ms: (n) => (n == null ? '–' : Math.round(n).toLocaleString('en-US') + ' ms'),
  times: (r) => (r == null ? '' : r.toFixed(1) + '×'),
  day: (iso) =>
    new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', { month: 'short', day: 'numeric', timeZone: 'UTC' }),
  weekday: (iso) =>
    new Date(iso + 'T00:00:00Z').toLocaleDateString('en-US', { weekday: 'short', timeZone: 'UTC' }),
};

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (k === 'class') node.className = v;
    else if (k.startsWith('on')) node.addEventListener(k.slice(2), v);
    else if (v != null) node.setAttribute(k, v);
  }
  node.append(...children.filter((c) => c != null));
  return node;
}

function svg(tag, attrs = {}) {
  const node = document.createElementNS(SVG, tag);
  for (const [k, v] of Object.entries(attrs)) node.setAttribute(k, v);
  return node;
}

// ---------- state and data ----------

const state = { service: 'all', from: '', to: '', search: '' };
let bounds = { first: '', last: '' };
let latest = null;

async function getJson(url) {
  const res = await fetch(url);
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(body.error || `Request failed (${res.status})`);
  return body;
}

async function load() {
  const params = new URLSearchParams({ service: state.service });
  if (state.from) params.set('from', state.from);
  if (state.to) params.set('to', state.to);
  try {
    latest = await getJson('/api/summary?' + params);
    $('error').hidden = true;
    render(latest);
  } catch (err) {
    $('error').textContent = err.message;
    $('error').hidden = false;
  }
}

function setService(name) {
  state.service = name;
  $('f-service').value = name;
  load();
}

// ---------- rendering ----------

const STATUS = {
  critical: { icon: '▲', label: 'Getting worse fast' },
  worse: { icon: '▲', label: 'Getting worse' },
  steady: { icon: '●', label: 'Steady' },
};

function render(data) {
  $('tooltip').hidden = true;
  const one = data.filters.service !== 'all';
  const win = data.window;
  $('subtitle').textContent =
    `${one ? data.filters.service : 'All services'} · ${fmt.day(data.filters.from)} – ${fmt.day(data.filters.to)} ` +
    `(${data.range.days} days)`;

  renderAlerts(data, one);
  renderTiles(data, one);

  const band = win ? { from: win.recent_from, label: `last ${win.size} days` } : null;
  $('c1-title').textContent = 'Error rate per day';
  lineChart($('chart-1'), data.daily, 'error_rate', { format: fmt.pct, tick: (v) => (v * 100).toFixed(1) + '%', band });
  if (one) {
    $('c2-title').textContent = 'p95 latency per day';
    lineChart($('chart-2'), data.daily, 'p95_ms', { format: fmt.ms, tick: fmt.int, band });
  } else {
    $('c2-title').textContent = 'Requests per day';
    lineChart($('chart-2'), data.daily, 'requests', { format: fmt.int, tick: fmt.compact, band });
  }

  renderTable(data);
  renderNotes(data);
}

function renderAlerts(data, one) {
  const box = $('alerts');
  box.replaceChildren();
  if (!data.window) {
    box.append(el('div', { class: 'alert' }, 'Pick at least 4 days to compare recent days with the days before.'));
    return;
  }
  if (!data.alerts.length) {
    box.append(
      el('div', { class: 'alert' }, el('span', { class: 'icon' }, '✓'),
        el('div', {}, el('strong', {}, 'Nothing is getting worse'),
          `No service's error rate or p95 rose past the alert line in the last ${data.window.size} days.`))
    );
    return;
  }
  for (const a of data.alerts) {
    const s = STATUS[a.severity];
    box.append(
      el('div', { class: 'alert ' + a.severity },
        el('span', { class: 'icon', 'aria-hidden': 'true' }, s.icon),
        el('div', {}, el('strong', {}, `${s.label}: ${a.service}`), a.message.replace(a.service + ': ', '')),
        one ? null : el('button', { type: 'button', onclick: () => setService(a.service) }, 'Look at ' + a.service))
    );
  }
}

function tile(label, value, foot) {
  return el('div', { class: 'tile' }, el('div', { class: 'label' }, label), el('div', { class: 'value' }, value),
    el('div', { class: 'foot' }, ...[].concat(foot)));
}

function renderTiles(data, one) {
  const k = data.kpis;
  const t = k.trend;
  const size = data.window?.size;
  const tiles = [];

  const errFoot = t
    ? [el('b', {}, `${fmt.pct(t.previous.error_rate)} → ${fmt.pct(t.recent.error_rate)}`),
        ` last ${size} days vs the ${size} before`]
    : `${fmt.int(k.errors)} errors`;
  tiles.push(tile('Error rate', fmt.pct(k.error_rate), errFoot));

  if (one) {
    const p95Foot = t && t.previous.p95_median_ms != null
      ? [el('b', {}, `${fmt.ms(t.previous.p95_median_ms)} → ${fmt.ms(t.recent.p95_median_ms)}`),
          ` last ${size} days vs the ${size} before`]
      : 'Median of the daily p95 values';
    tiles.push(tile('Typical p95 latency', fmt.ms(k.p95_median_ms), p95Foot));
  } else {
    const worse = data.services.filter((s) => s.trend && s.trend.status !== 'steady');
    tiles.push(tile('Services getting worse', `${worse.length} of ${data.services.length}`,
      worse.length ? worse.map((s) => s.service).join(', ') : 'All steady'));
  }

  tiles.push(tile('Cost per 1M requests', fmt.usd(k.cost_per_million),
    [el('b', {}, fmt.usd(k.cost_usd)), ' total',
      k.cost_unknown_days ? ` · ${k.cost_unknown_days} day with unknown cost left out` : '']));

  tiles.push(tile('Requests', fmt.compact(k.requests), `${fmt.int(k.errors)} errors`));
  $('tiles').replaceChildren(...tiles);
}

function change(before, now, r, format, flagged) {
  if (before == null || now == null) return el('span', { class: 'muted' }, '–');
  return el('span', {}, `${format(before)} → ${format(now)} `,
    el('span', { class: flagged ? '' : 'muted' }, flagged ? `▲ ${fmt.times(r)}` : fmt.times(r)));
}

function renderTable(data) {
  const q = state.search.trim().toLowerCase();
  const rows = data.services.filter((s) => !q || s.service.includes(q) || (s.region || '').includes(q));
  const sparkMax = Math.max(...data.services.flatMap((s) => s.error_rate_daily.map((v) => v ?? 0)), 0.0001);
  const body = document.querySelector('#services tbody');
  body.replaceChildren();

  for (const s of rows) {
    const t = s.trend;
    const st = STATUS[t?.status ?? 'steady'];
    const selected = data.filters.service === s.service;
    const tr = el('tr', {
      class: selected ? 'selected' : '', tabindex: '0',
      'aria-label': `${s.service}: show only this service`,
      onclick: () => setService(selected ? 'all' : s.service),
      onkeydown: (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); setService(selected ? 'all' : s.service); } },
    },
      el('td', {}, el('strong', {}, s.service), el('span', { class: 'region' }, s.region ?? '')),
      el('td', {}, t ? el('span', { class: 'badge ' + t.status }, el('span', { 'aria-hidden': 'true' }, st.icon), st.label)
        : el('span', { class: 'muted' }, '–')),
      el('td', { class: 'num' }, fmt.int(s.requests)),
      el('td', { class: 'num' }, fmt.pct(s.error_rate)),
      el('td', { class: 'num' }, t ? change(t.previous.error_rate, t.recent.error_rate, t.error_rate_ratio, fmt.pct, t.error_worse) : '–'),
      el('td', { class: 'num' }, t ? change(t.previous.p95_median_ms, t.recent.p95_median_ms, t.p95_ratio, fmt.ms, t.p95_worse) : '–'),
      el('td', { class: 'num' }, fmt.usd(s.cost_usd) + (s.cost_unknown_days ? ' *' : '')),
      el('td', { class: 'num' }, fmt.usd(s.cost_per_million)),
      el('td', {}, sparkline(s.error_rate_daily, sparkMax)));
    body.append(tr);
  }
  if (!rows.length) body.append(el('tr', {}, el('td', { colspan: '9', class: 'muted' }, `No service matches “${state.search}”.`)));

  const size = data.window?.size;
  $('table-hint').textContent =
    (size ? `“Recent vs before” compares the last ${size} days with the ${size} days before them. ` : '') +
    'Click a row to focus on that service. Sparklines share one scale. * one day of cost is unknown.';
}

function sparkline(values, max) {
  const w = 120, h = 26, n = values.length;
  const root = svg('svg', { class: 'spark', width: w, height: h, viewBox: `0 0 ${w} ${h}`, role: 'img', 'aria-label': 'Error rate by day' });
  const pts = values
    .map((v, i) => (v == null ? null : `${(n > 1 ? (i / (n - 1)) * (w - 2) : 0) + 1},${h - 2 - (v / max) * (h - 4)}`))
    .filter(Boolean);
  root.append(svg('polyline', { points: pts.join(' ') }));
  return root;
}

function renderNotes(data) {
  $('notes-summary').textContent = `Data notes (${data.issues.length})`;
  const list = $('notes');
  list.replaceChildren();
  if (!data.issues.length) list.append(el('li', {}, 'No data problems in this view.'));
  for (const i of data.issues) {
    list.append(el('li', {}, el('code', {}, `${i.date ?? '?'} ${i.service ?? ''}`), ' — ' + i.message));
  }
}

// ---------- line chart (one series, one axis) ----------

function niceMax(v) {
  if (!(v > 0)) return 1;
  const pow = 10 ** Math.floor(Math.log10(v));
  for (const m of [1, 1.5, 2, 2.5, 3, 4, 5, 6, 8, 10]) if (v <= m * pow) return m * pow;
  return 10 * pow;
}

function lineChart(host, daily, key, { format, tick, band }) {
  host.replaceChildren();
  const pts = daily.map((d) => ({ date: d.date, v: d[key], incomplete: d.incomplete }));
  if (!pts.some((p) => p.v != null)) {
    host.append(el('div', { class: 'empty' }, 'No data for this view.'));
    return;
  }
  const W = 560, H = 230, m = { t: 16, r: 14, b: 26, l: 48 };
  const iw = W - m.l - m.r, ih = H - m.t - m.b;
  const max = niceMax(Math.max(...pts.map((p) => p.v ?? 0)));
  const x = (i) => m.l + (pts.length > 1 ? (i / (pts.length - 1)) * iw : iw / 2);
  const y = (v) => m.t + ih - (v / max) * ih;

  const root = svg('svg', { viewBox: `0 0 ${W} ${H}`, role: 'img' });
  root.setAttribute('aria-label', `${key.replace('_', ' ')} per day, ${fmt.day(pts[0].date)} to ${fmt.day(pts.at(-1).date)}`);

  if (band) {
    const i0 = pts.findIndex((p) => p.date >= band.from);
    if (i0 > 0) {
      const bx = x(i0) - (x(1) - x(0)) / 2;
      root.append(svg('rect', { class: 'band', x: bx, y: m.t, width: m.l + iw - bx, height: ih }));
      const label = svg('text', { class: 'band-label', x: bx + 5, y: m.t + 11 });
      label.textContent = band.label;
      root.append(label);
    }
  }

  for (let i = 0; i <= 4; i++) {
    const v = (max / 4) * i;
    root.append(svg('line', { class: 'grid', x1: m.l, x2: m.l + iw, y1: y(v), y2: y(v) }));
    const t = svg('text', { class: 'axis', x: m.l - 8, y: y(v) + 4, 'text-anchor': 'end' });
    t.textContent = tick(v);
    root.append(t);
  }
  const step = Math.max(1, Math.ceil(pts.length / 6));
  for (let i = 0; i < pts.length; i += step) {
    const t = svg('text', { class: 'axis', x: x(i), y: H - 6, 'text-anchor': 'middle' });
    t.textContent = fmt.day(pts[i].date);
    root.append(t);
  }

  // One path; a missing day breaks the line instead of being drawn as zero.
  let d = '', pen = false;
  pts.forEach((p, i) => {
    if (p.v == null) { pen = false; return; }
    d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)},${y(p.v).toFixed(1)}`;
    pen = true;
  });
  root.append(svg('path', { class: 'line', d }));
  // Points with no neighbour on either side would otherwise be invisible.
  pts.forEach((p, i) => {
    if (p.v != null && pts[i - 1]?.v == null && pts[i + 1]?.v == null) {
      root.append(svg('circle', { class: 'dot', cx: x(i), cy: y(p.v), r: 4 }));
    }
  });

  const cross = svg('line', { class: 'cross', y1: m.t, y2: m.t + ih, visibility: 'hidden' });
  const dot = svg('circle', { class: 'dot', r: 4.5, visibility: 'hidden' });
  const hit = svg('rect', { x: m.l, y: m.t, width: iw, height: ih, fill: 'transparent' });
  root.append(cross, dot, hit);

  const tip = $('tooltip');
  const hide = () => { cross.setAttribute('visibility', 'hidden'); dot.setAttribute('visibility', 'hidden'); tip.hidden = true; };
  hit.addEventListener('pointerleave', hide);
  hit.addEventListener('pointermove', (e) => {
    const box = root.getBoundingClientRect();
    const px = ((e.clientX - box.left) / box.width) * W;
    const i = Math.max(0, Math.min(pts.length - 1, Math.round(((px - m.l) / iw) * (pts.length - 1))));
    const p = pts[i];
    cross.setAttribute('x1', x(i)); cross.setAttribute('x2', x(i)); cross.setAttribute('visibility', 'visible');
    if (p.v == null) dot.setAttribute('visibility', 'hidden');
    else { dot.setAttribute('cx', x(i)); dot.setAttribute('cy', y(p.v)); dot.setAttribute('visibility', 'visible'); }
    tip.replaceChildren(el('span', {}, `${fmt.weekday(p.date)} ${fmt.day(p.date)}`), p.v == null ? (p.incomplete ? 'Incomplete day (see data notes)' : 'No data') : format(p.v));
    tip.hidden = false;
    const tw = tip.offsetWidth;
    tip.style.left = Math.min(window.innerWidth - tw - 8, Math.max(8, e.clientX + 14)) + 'px';
    tip.style.top = Math.max(8, e.clientY - 44) + 'px';
  });

  host.append(root);
}

// ---------- wiring ----------

async function init() {
  try {
    const meta = await getJson('/api/services');
    bounds = meta;
    for (const s of meta.services) $('f-service').append(el('option', { value: s }, s));
    for (const id of ['f-from', 'f-to']) { $(id).min = meta.first; $(id).max = meta.last; }
    $('f-from').value = meta.first;
    $('f-to').value = meta.last;
  } catch (err) {
    $('error').textContent = err.message;
    $('error').hidden = false;
    return;
  }

  $('f-service').addEventListener('change', (e) => setService(e.target.value));
  const onDate = () => {
    state.from = $('f-from').value || bounds.first;
    state.to = $('f-to').value || bounds.last;
    load();
  };
  $('f-from').addEventListener('change', onDate);
  $('f-to').addEventListener('change', onDate);
  $('f-search').addEventListener('input', (e) => { state.search = e.target.value; if (latest) renderTable(latest); });
  $('f-reset').addEventListener('click', () => {
    Object.assign(state, { service: 'all', from: '', to: '', search: '' });
    $('f-service').value = 'all'; $('f-from').value = bounds.first; $('f-to').value = bounds.last; $('f-search').value = '';
    load();
  });
  $('filters').addEventListener('submit', (e) => e.preventDefault());
  load();
}

init();
