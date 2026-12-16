# Service health dashboard

The page an operations lead opens first: thirty days of usage for eight services, boiled down to
"is anything getting worse, and where".

**Live:** https://service-dashboard-rba9.onrender.com/ (free Render plan; the first load after a quiet
spell can take up to a minute while it wakes up)

![Dashboard](docs/screenshot.png)

## Run it

Needs Node 20 or newer. No dependencies, so there is nothing to install.

```bash
npm start
```

Then open http://localhost:3000 (set `PORT` to change the port).

```bash
npm test
```

### Deploy

[![Deploy to Render](https://render.com/images/deploy-to-render-button.svg)](https://render.com/deploy?repo=https://github.com/rkrajukhunt/id8devhub-service-dashboard)

`render.yaml` describes a free Render web service that runs `npm start`. On the free plan the service
sleeps when idle, so the first request after a quiet spell can take up to a minute.

## What the page shows

- **Needs attention** – written by the page itself. Each service's last 7 days are compared with the
  7 days before. A service is flagged when its error rate is at least 1.5× higher (and up by at least
  0.1 points) or its p95 latency is at least 1.25× higher. On this data it flags one thing: `search`,
  error rate 0.84% → 2.70% and p95 264 ms → 1,102 ms.
- **Three numbers to decide from** – error rate (with recent vs before), how many services are getting
  worse, and cost per million requests. A plain request count sits beside them for scale. When one
  service is selected, the second tile becomes that service's typical p95.
- **Two charts** – error rate per day, and requests per day (or p95 per day for a single service).
- **Services table** – one row per service with the same recent-vs-before comparison. Click a row to
  filter to it.
- **Filters** – service, date range, and a search box over service name and region.
- **Data notes** – every row that was fixed, left out or is missing, so nothing is hidden.

Why 7 days against 7 days: traffic drops by about 40% at weekends, so comparing equal weeks keeps the
weekday mix the same on both sides. Rates are used instead of raw error counts for the same reason.

## Rough edges in the data, and what I did

| What | Where | Handling |
|---|---|---|
| Exact duplicate row | `payments-api`, Oct 12 | Counted once. |
| Negative cost (`-130.28`) | `search`, Oct 9 | Cost treated as unknown and left out of cost totals and unit cost; the rest of the row is kept. I did not flip the sign, because that would be a guess. |
| Missing p95 (`null`) | `media-resize` Oct 5, `auth-api` Oct 15 | Kept as a gap. Not filled in, not counted as zero. |
| Service named `Payments-API` | Oct 19 | Names are lower-cased, which makes this a second, different `payments-api` row for that day. Its numbers (588k requests, 46 ms) look like `web-gateway`, which has no row that day. I set the row aside rather than add it to either service, and the page says so. |
| Missing day | `web-gateway`, Oct 19 | Reported. In the all-services charts that day is left blank instead of being drawn about a third too low. |
| Rows out of date order | Oct 25/26 | Sorted by date. |

All of this is in `src/clean.js`, with the rules listed at the top of the file.

## Layout

```
src/clean.js     raw rows -> trusted rows + a list of issues
src/metrics.js   totals, recent-vs-before comparison, alerts
src/server.js    HTTP API and static files (node:http)
public/          the page: plain HTML, CSS and JS, charts drawn as SVG
test/            node:test tests for cleaning and metrics
data/            the dataset as provided
```

API:

- `GET /api/services` – service names and the first and last date.
- `GET /api/summary?service=search&from=2026-10-10&to=2026-10-30` – everything the page renders.
  All parameters are optional. Unknown services and bad dates return 400.

## How I checked it

- 14 tests: each cleaning rule on small made-up rows, the alert logic on made-up series, and two tests
  against the real file (the exact list of issues found, and that `search` is the only alert).
- Opened the page in a browser at desktop and phone width, light and dark, with a service selected and
  with a 3-day range, and checked there were no console errors.
- Recomputed the `search` figures by hand from the raw file.

## One thing I'd change

The alert fires late. `search` starts climbing on Oct 21, but a 7-day window ending Oct 23 still shows
only 1.4× and stays quiet; it first fires on Oct 24, three days in. I'd add a shorter check beside it (for
example the last 3 days against the same weekdays a week earlier), or compare against each service's
own agreed targets if the team has them. I didn't invent targets: `reports` runs at about 1% errors all
month and I can't tell from the data whether that is acceptable.

Smaller things: the totals for the whole period are missing `web-gateway`'s Oct 19 traffic (about 1.3%
of requests), and the alert thresholds are constants in `src/metrics.js` rather than settings.
