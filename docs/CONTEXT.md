# Pulse Analytics & Uptime: project knowledge & context

Single source of truth for how this project works, why it is built this way, and how to run, deploy and extend it.

---

## 1. What it is

Privacy-friendly web analytics and automated uptime monitoring, built and run by Ravindra Chaubey on his own sites.

- Counts page views, unique visitors, top pages, referrers, countries, devices, browsers and custom events.
- **No cookies, no IP addresses stored, no personal data.**
- Automated uptime monitoring: checks sites/endpoints every minute from Cloudflare's edge, alerts on state transitions to Telegram, and provides instant zero-JS status page and JSON APIs.
- Adding a site once enables both analytics ingestion and uptime checks.
- Runs entirely on **Cloudflare's free tier** (Workers + D1). Cost: ₹0/month.
- Currently tracks: `ravindrachaubey.vercel.app` (the portfolio) and other personal projects.

| | |
|---|---|
| Live Worker | https://pulse-analytics.ravindrachaubey.workers.dev |
| Tracker | https://pulse-analytics.ravindrachaubey.workers.dev/pulse.js |
| Dashboard | https://pulse-analytics.ravindrachaubey.workers.dev/dashboard/ |
| Public Status Page | https://pulse-analytics.ravindrachaubey.workers.dev/status |
| Stats (portfolio, 30 days) | https://pulse-analytics.ravindrachaubey.workers.dev/api/stats?site=ravindrachaubey.vercel.app&days=30 |
| Uptime Status API | https://pulse-analytics.ravindrachaubey.workers.dev/api/uptime |
| Repo | https://github.com/cypher1ravi/pulse-analytics |
| Self-monitoring | `.github/workflows/watchdog.yml` (GitHub Action checks `/healthz` every 10 min) |

---

## 2. Architecture

```
Visitor's browser                      Cloudflare (nearest data centre)                 Cloudflare D1
─────────────────                      ─────────────────────────────────                ─────────────
page loads
  └─ <script src=".../pulse.js">  ───▶ Static asset (public/pulse.js)
                                        served free, no Worker invocation
pulse.js runs
  └─ sendBeacon POST /collect     ───▶ Worker (src/app.ts, Hono)
     body: JSON as text/plain           1. per-IP rate limit (60/min)
                                        2. parse + validate JSON (src/validate.ts)
                                        3. site allow-list (sites table, 60s cache)
                                        4. drop bots (user-agent)
                                        5. enrich: device, browser, country,
                                           referrer host, daily visitor id
                                        6. build an anonymised EventRow + UUID
                                        7. send to queue "pulse-events"         (falls back to a direct
                                        returns 202                              INSERT if the send fails)

Queue consumer (src/events.ts)    ◀─── batches of up to 100 events or 10 s
  └─ one D1 batch: INSERT OR IGNORE by event_id                          ───▶  events table
     ack on success · retry with back-off on failure · 5 failures ──▶ pulse-events-dlq

Dashboard / you
  └─ GET /api/stats?site=&days=   ───▶ Worker: 8 SELECTs in one D1 batch        ◀───  events table
  └─ GET /api/live?site=          ───▶ unique visitors in last 5 min
  └─ GET /api/uptime              ───▶ 24 h / 7 d / 30 d uptime, daily bars     ◀───  checks_hourly + checks_daily
  └─ GET /status                  ───▶ server-rendered status page (HTML)       ◀───  (same, one D1 batch)
  └─ GET /api/sites               ───▶ sites with associated monitors           ◀───  sites + monitors

Cron "* * * * *" (every minute)  ───▶ 1. runChecks() on enabled monitors        ───▶  rollups (+ failures, state changes)
                                         retry on blips, alert on transition    ───▶  Telegram API
                                      2. at UTC minute 0: prune incidents and rollups
                                      3. at UTC 03:00: cleanup() events > 400d
```

### Source files

| File | Responsibility |
|---|---|
| `public/pulse.js` | Tracker. Sends one event per page view, handles SPA navigation, exposes `window.pulse(name)`. Skips localhost and bots. |
| `public/dashboard/` | Dashboard SPA: `index.html`, `styles.css`, `app.js`, `charts.js`, `format.js`. Six tabs: Overview, Pages, Sources, Events, Uptime, Sites. |
| `src/index.ts` | Worker entry: `fetch` → Hono app; `scheduled` → uptime checks, hourly checks pruning, daily analytics cleanup. |
| `src/app.ts` | Routes, CORS, rate limiting, sites allow-list cache, Admin API (`/api/sites`, `/api/monitors`), uptime status routes, cleanup. |
| `src/events.ts` | Event pipeline: `recordEvent()` (queue producer with direct-write fallback), `consumeEvents()` (batch consumer), `insertEvents()` (one D1 batch, idempotent). |
| `src/validate.ts` | Hand-written payload validation for analytics events. |
| `src/enrich.ts` | User-agent parsing, daily visitor id (SHA-256 via Web Crypto), referrer cleaning, site normalisation. |
| `src/stats.ts` | `getStats()` (one D1 batch) and `getLive()`. |
| `src/uptime/check.ts` | `checkSite()`: HTTP fetch with timeout and blip retries, returns status code, response ms, error. |
| `src/uptime/alert.ts` | `findTransitions()`, alert text formatting, `sendAlert()` to Telegram via Bot API. |
| `src/uptime/monitor.ts` | `runChecks()`: checks monitors, updates hourly/daily rollups, logs failures, updates `monitor_state` on change, prunes. `getStatus()`: one batch over the rollups. `MAX_MONITORS`. |
| `src/uptime/page.ts` | `renderStatusPage()`: zero-JS server-rendered HTML status page styled in Pulse tokens. |
| `migrations/0001_init.sql` | `events` table + `(site, ts)` index. |
| `migrations/0004_event_ids.sql` | `events.event_id` + unique index, so redelivered queue messages are ignored. |
| `migrations/0002_sites_uptime.sql` | `sites`, `monitors`, `checks`, `monitor_state` + seed rows. |
| `migrations/0003_uptime_rollups.sql` | `checks_hourly`, `checks_daily`, `uptime_meta`; converts existing raw checks into rollups and keeps only failures. |
| `test/d1.ts` | D1 stand-in on Node's built-in `node:sqlite`. |
| `test/collect.test.ts` | Analytics, allow-list, sites CRUD, monitors CRUD, and `/status` tests. |
| `test/uptime.test.ts` | HTTP checks, retry logic, alert transitions, scheduled runner tests. |
| `wrangler.jsonc` | Worker config: D1 binding, assets dir, vars, cron triggers. |
| `.github/workflows/watchdog.yml` | Self-monitoring: pings `/healthz` every 10 min, alerts to Telegram on failure. |

---

## 3. Data model

```sql
-- Analytics events
events (
  ts         TEXT     -- ISO 8601 UTC
  site       TEXT     -- normalised hostname, no "www."
  path       TEXT     -- pathname only: query string and #hash removed
  event      TEXT     -- 'pageview' or custom name
  referrer   TEXT     -- referrer HOSTNAME only
  country    TEXT     -- 2-letter code from request.cf.country
  device     TEXT     -- desktop | mobile | tablet
  browser    TEXT     -- Chrome | Safari | Firefox | Edge | Opera | Other
  screen_w   INTEGER  -- window.innerWidth
  visitor_id TEXT     -- daily-rotating anonymous hash (16 hex chars)
)
INDEX idx_events_site_ts (site, ts);

-- Tracked sites (authoritative allow-list for /collect)
sites (
  domain     TEXT PRIMARY KEY,  -- e.g. 'ravindrachaubey.vercel.app'
  name       TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- Uptime monitors (up to 15 enabled)
monitors (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL UNIQUE,   -- key in rollups, state and alerts
  url           TEXT NOT NULL,          -- https:// only
  expect_status INTEGER,                -- NULL = any status < 400
  must_contain  TEXT,
  site_domain   TEXT,                   -- NULL = uptime-only (e.g. an API health check)
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL
);

-- Incident log: FAILED checks only. Pruned after UPTIME_RETENTION_DAYS.
checks (ts, monitor, url, up, status_code, response_ms, error)
INDEX idx_checks_monitor_ts (monitor, ts);

-- Rollups, upserted by every cron run (WITHOUT ROWID: the primary key is the table).
checks_hourly (hour, monitor, up, n, ms_sum, ms_n)  PRIMARY KEY (hour, monitor)  -- kept 2 days
checks_daily  (day,  monitor, up, n, ms_sum, ms_n)  PRIMARY KEY (day, monitor)   -- kept UPTIME_RETENTION_DAYS
-- up / n = successful / total checks; ms_sum / ms_n = response times of successful checks.

-- Last known status per monitor; written only when it changes (drives alerts).
monitor_state (monitor PRIMARY KEY, up, since)

-- Key/value: last_run = time of the latest cron run.
uptime_meta (key PRIMARY KEY, value)
```

Every stats query filters `WHERE site = ? AND ts >= ?`, so the composite index means D1 reads only rows in the requested range.

**Why rollups.** The first merged version computed uptime by scanning raw per-minute checks: ~43k rows per monitor per query, ~350k rows per dashboard refresh. D1's free plan allows 5M rows read per day, so one open dashboard (polling every 30 s) would have used it up in minutes and broken analytics too. With rollups a status read is ~25 hourly + 30 daily rows per monitor (≈ 225 rows for 4 monitors), and storing only failures keeps writes low.

---

## 4. Key design decisions

### 4.0 Event ingestion through a queue, written in batches
- `/collect` does the cheap, personal part (validate, rate-limit, hash the visitor, look up country) and hands an **already anonymised** event to Cloudflare Queues. The IP and user agent never leave the request.
- The queue consumer receives up to **100 events or whatever arrived in 10 s** and writes them in **one D1 batch** (a single transaction). Fewer round trips, and traffic spikes are smoothed instead of hitting D1 one row at a time.
- **At-least-once delivery** means a batch can be delivered twice. Each event carries a UUID (`event_id`) with a unique index and `INSERT OR IGNORE`, so retries never create duplicates.
- **Failures:** if D1 fails, every message is retried with exponential back-off (10 s, 20 s, 40 s … max 5 min); after 5 attempts it goes to `pulse-events-dlq` (kept 24 h) instead of being lost. Malformed messages are acknowledged and logged, since retrying can't fix them.
- **Fallback:** if the queue isn't bound or `send()` fails (for example the free plan's daily queue operations are used up, ~10k/day ≈ 3,300 events), `/collect` writes the event directly. The dashboard keeps working either way.
- Trade-off: events show up in the dashboard up to ~10 s later than with direct writes.

### 4.1 Merging Analytics and Uptime
- Having separate workers and databases duplicated Cloudflare Cron Triggers, D1 bindings, and administrative overhead.
- In Pulse, adding a site once gives both web analytics tracking and uptime checks.
- The Worker runs on a single `"* * * * *"` cron, keeping CPU and invocation usage well within Cloudflare free-tier quotas.

### 4.2 15 enabled monitors (`MAX_MONITORS`)
- **Writes:** each monitor costs 2 rollup upserts per minute = 2,880 D1 rows written per day. 15 monitors ≈ 43k/day, leaving more than half of the free 100k/day for analytics events and incidents.
- **Subrequests:** each check is 1 fetch (2 when retrying a failure) plus 1 Telegram call per transition, well under the 50-per-invocation limit.
- Enforced when creating a monitor and when re-enabling a disabled one.

### 4.3 In-Memory 60-Second Cache for Sites
- `/collect` checks if the incoming event's domain is allowed. Querying D1 on every beacon would multiply D1 reads unnecessarily.
- An in-memory cache with a 60-second TTL validates events with near-zero latency and minimal D1 overhead.
- If the `sites` table is empty (fresh local setup), all domains are allowed in dev mode.

### 4.4 Admin API Security
- Mutating sites and monitors (`POST /api/sites`, `DELETE /api/sites/:domain`, `POST /api/monitors`, etc.) requires `Authorization: Bearer <ADMIN_TOKEN>`.
- Token comparison is constant-time (`timingSafeEqual`) to prevent timing attacks.
- If `ADMIN_TOKEN` is unset on the server, the Admin API is disabled entirely with `403 Forbidden`.

### 4.5 Self-Monitoring Watchdog
- A monitoring system cannot reliably monitor itself from within the same runtime.
- A GitHub Actions workflow (`.github/workflows/watchdog.yml`) runs every 10 minutes, checks `https://pulse-analytics.ravindrachaubey.workers.dev/healthz`, and dispatches an alert to Telegram if Cloudflare or the Worker ever becomes unresponsive.

---

## 5. Operations & Migration of Legacy History

Optional: import history from the old `uptime-monitor` database. Its raw rows become daily rollups and its failures become incidents. Run it **before** the new Worker's first cron run of the day, otherwise `INSERT OR IGNORE` skips today's row.

```bash
npx wrangler d1 export uptime --remote --table checks --no-schema --output uptime-checks.sql
# In uptime-checks.sql, rewrite "INSERT INTO checks" to "INSERT INTO checks_import"
npx wrangler d1 execute pulse --remote --command "CREATE TABLE checks_import (ts TEXT, site TEXT, url TEXT, up INTEGER, status_code INTEGER, response_ms INTEGER, error TEXT);"
npx wrangler d1 execute pulse --remote --file uptime-checks.sql
npx wrangler d1 execute pulse --remote --command "INSERT OR IGNORE INTO checks_daily (day, monitor, up, n, ms_sum, ms_n) SELECT substr(ts,1,10), site, SUM(up), COUNT(*), COALESCE(SUM(CASE WHEN up=1 THEN response_ms END),0), SUM(CASE WHEN up=1 AND response_ms IS NOT NULL THEN 1 ELSE 0 END) FROM checks_import GROUP BY 1, 2; INSERT INTO checks (ts, monitor, url, up, status_code, response_ms, error) SELECT ts, site, url, 0, status_code, response_ms, error FROM checks_import WHERE up = 0; DROP TABLE checks_import;"
```

Monitor names ("Portfolio", "Folify", "Portfolio sitemap") match the old site names, so history lines up.

Handy queries:
```bash
npx wrangler d1 execute pulse --remote --command "SELECT * FROM monitor_state"
npx wrangler d1 execute pulse --remote --command "SELECT ts, monitor, error FROM checks ORDER BY ts DESC LIMIT 20"   # recent incidents
```
