import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import path from 'node:path';
import { cleanRows } from './clean.js';
import { summarize } from './metrics.js';

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const PUBLIC_DIR = path.join(ROOT, 'public');
const DATA_FILE = process.env.DATA_FILE || path.join(ROOT, 'data', 'service-usage.json');

const TYPES = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
};

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

function sendJson(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

export async function createApp(dataFile = DATA_FILE) {
  const cleaned = cleanRows(JSON.parse(await readFile(dataFile, 'utf8')));

  return createServer(async (req, res) => {
    const url = new URL(req.url, 'http://localhost');
    if (req.method !== 'GET') return sendJson(res, 405, { error: 'GET only' });

    if (url.pathname === '/api/services') {
      return sendJson(res, 200, {
        services: cleaned.services,
        first: cleaned.dates[0],
        last: cleaned.dates[cleaned.dates.length - 1],
      });
    }

    if (url.pathname === '/api/summary') {
      const service = url.searchParams.get('service') || 'all';
      const from = url.searchParams.get('from') || undefined;
      const to = url.searchParams.get('to') || undefined;
      if (service !== 'all' && !cleaned.services.includes(service.toLowerCase())) {
        return sendJson(res, 400, { error: `Unknown service "${service}"`, services: cleaned.services });
      }
      for (const d of [from, to]) {
        if (d && !DATE_RE.test(d)) return sendJson(res, 400, { error: 'Dates must be YYYY-MM-DD' });
      }
      if (from && to && from > to) return sendJson(res, 400, { error: '"from" must not be after "to"' });
      return sendJson(res, 200, summarize(cleaned, { service, from, to }));
    }

    if (url.pathname.startsWith('/api/')) return sendJson(res, 404, { error: 'Not found' });

    // Static files. Only plain file names inside public/ are served.
    const name = url.pathname === '/' ? 'index.html' : path.basename(url.pathname);
    try {
      const body = await readFile(path.join(PUBLIC_DIR, name));
      res.writeHead(200, { 'content-type': TYPES[path.extname(name)] || 'application/octet-stream' });
      res.end(body);
    } catch {
      res.writeHead(404, { 'content-type': 'text/plain' });
      res.end('Not found');
    }
  });
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT) || 3000;
  const app = await createApp();
  app.listen(port, () => console.log(`Service dashboard: http://localhost:${port}`));
}
