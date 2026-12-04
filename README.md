# Pulse Analytics & Uptime

Privacy-friendly web analytics and automated uptime monitoring in one unified product. No cookies, no IP addresses stored, and it runs entirely on **Cloudflare's free tier** (Workers + D1).

```
your site ── pulse.js ──▶ Worker /collect ──▶ Queue ──▶ consumer ──▶ D1 (SQLite at the edge) ◀── /api/stats ◀── dashboard
             sendBeacon   validate · rate-limit       batches of 100 / 10 s, one transaction,
                          drop bots · anonymise        idempotent, retries + dead-letter queue

cron (* * * * *) ───────▶ checkSite() ───────────────▶ checks table + alert ──▶ Telegram (on state change)
                          prune hourly / daily         feeds /status & /api/uptime
```

> Full project notes (architecture, decisions, operations): [docs/CONTEXT.md](docs/CONTEXT.md)

## Features
- **~1 KB tracker** (`public/pulse.js`), served as a static asset: page views, single-page-app navigation, custom events via `window.pulse("signup")`
- **Queue-based ingestion**: events go through Cloudflare Queues and are written to D1 in batches (one transaction per batch), with exponential-backoff retries, a dead-letter queue, idempotent writes (`event_id`), and a direct-write fallback
- **Unified Site Management**: Adding a site once enables both privacy-friendly analytics and automated uptime monitoring
- **Cookie-free unique visitors**: a daily-rotating SHA-256 hash of salt + IP + user agent. It can't be reversed and resets every day; the IP itself is never stored
- **Country detection** from Cloudflare's request metadata
- **Automated Uptime Monitoring**: Checked every minute with retries on blips; state transitions alert instantly to Telegram
- **Zero-JavaScript Status Page**: `/status` renders instantly with 30-day response and uptime history
- **Interactive Dashboard**: Overview, Pages, Sources, Events, Uptime, and Sites management with theme switching and live visitor counter
- **Indexed queries** `(site, ts)` keep reads tiny; a minute cron handles checks, pruning checks at minute 0 and analytics events daily at 03:00 UTC
- **Self-Monitoring Watchdog**: GitHub Action pinging `/healthz` every 10 minutes to notify if Cloudflare or the Worker ever stalls

## API & Endpoints

| Endpoint | Auth | Description |
|---|---|---|
| `GET /dashboard/` | Public / Token | Real-time analytics & uptime dashboard UI |
| `GET /pulse.js` | Public | The tracker script |
| `POST /collect` | Public | Receives events (`{ site, path, event?, referrer?, screen_w? }`) validated against `sites` table |
| `GET /api/stats?site=example.com&days=30&tz=330` | Public / `STATS_TOKEN` | Dashboard analytics data (`tz` in minutes, e.g. `330` for IST) |
| `GET /api/live?site=example.com` | Public / `STATS_TOKEN` | Active visitors in the last 5 minutes |
| `GET /status` | Public | Server-rendered public uptime status page |
| `GET /api/uptime` | Public / `STATS_TOKEN` | JSON uptime status and 30-day daily breakdown |
| `GET /api/sites` | Public / `STATS_TOKEN` | List tracked sites with their attached monitors |
| `POST /api/sites` | Admin (`Bearer <ADMIN_TOKEN>`) | Add site `{ domain, name, monitor?: true }` |
| `DELETE /api/sites/:domain` | Admin (`Bearer <ADMIN_TOKEN>`) | Delete site, its monitors, and state (analytics events are preserved) |
| `POST /api/monitors` | Admin (`Bearer <ADMIN_TOKEN>`) | Add monitor `{ name, url, expectStatus?, mustContain?, siteDomain? }` |
| `PATCH /api/monitors/:id` | Admin (`Bearer <ADMIN_TOKEN>`) | Update monitor `{ enabled?, expectStatus?, mustContain? }` |
| `DELETE /api/monitors/:id` | Admin (`Bearer <ADMIN_TOKEN>`) | Delete monitor and state |
| `GET /healthz` | Public | Healthcheck endpoint (`{"ok":true,"ts":...}`) |

## Add it to a site
```html
<script defer src="https://pulse-analytics.<your-subdomain>.workers.dev/pulse.js"
        data-endpoint="https://pulse-analytics.<your-subdomain>.workers.dev/collect"></script>
```

## Run tests
```bash
npm install
npm test          # API + SQL + Uptime tests on Node's built-in SQLite (same dialect as D1)
npm run typecheck
```
Local server: `npm run db:migrate:local && npm run dev`.

## Deploy (free, no card)
```bash
npx wrangler login                     # opens the browser, free Cloudflare account
npx wrangler d1 create pulse           # copy the database_id into wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put VISITOR_SALT   # paste any long random string
npx wrangler secret put ADMIN_TOKEN    # token for managing sites and monitors
npx wrangler secret put TELEGRAM_BOT_TOKEN # (optional) for uptime alerts
npx wrangler secret put TELEGRAM_CHAT_ID   # (optional) for uptime alerts
npx wrangler deploy                    # prints your https://pulse-analytics.<subdomain>.workers.dev URL
```

Manage tracked domains and monitor URLs in the **Sites** tab of the dashboard or via the Admin API.

**Free tier headroom:** 100,000 requests/day, 100,000 D1 rows written/day, and 5M D1 rows read/day. Uptime is kept as hourly/daily rollups (a status read is ~200 rows) and capped at 15 monitors (~43k writes/day), so everything stays inside Cloudflare's free tier.
