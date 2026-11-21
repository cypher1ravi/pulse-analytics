# Pulse Analytics

Privacy-friendly web analytics I run on my own sites. No cookies, no IP addresses stored, and it runs entirely on **Cloudflare's free tier** (Workers + D1).

```
your site ── pulse.js ──▶ Cloudflare Worker (Hono) ──▶ D1 (SQLite at the edge) ◀── /api/stats ◀── dashboard
             sendBeacon   validate · rate-limit · drop bots
                          country from Cloudflare · daily anonymous visitor id
```

## Features
- **~1 KB tracker** (`public/pulse.js`), served as a static asset: page views, single-page-app navigation, custom events via `window.pulse("signup")`
- **Cookie-free unique visitors**: a daily-rotating SHA-256 hash of salt + IP + user agent. It can't be reversed and resets every day; the IP itself is never stored
- **Country detection** from Cloudflare's request metadata
- **Stats API** in one D1 batch: views, visitors, daily series, top pages, referrers, countries, devices, browsers, custom events, live visitors
- Indexed queries `(site, ts)` keep reads tiny; a daily cron trims old data
- Public or token-protected stats

## API
| Endpoint | Description |
|---|---|
| `GET /pulse.js` | The tracker script |
| `POST /collect` | Receives events (`{ site, path, event?, referrer?, screen_w? }`) |
| `GET /api/stats?site=example.com&days=30` | Dashboard data |
| `GET /api/live?site=example.com` | Visitors in the last 5 minutes |

## Add it to a site
```html
<script defer src="https://pulse-analytics.<your-subdomain>.workers.dev/pulse.js"
        data-endpoint="https://pulse-analytics.<your-subdomain>.workers.dev/collect"></script>
```

## Run tests
```bash
npm install
npm test          # API + SQL tests on Node's built-in SQLite (same dialect as D1)
npm run typecheck
```
Local server: `npm run db:migrate:local && npm run dev` (needs the Microsoft Visual C++ Redistributable on Windows).

## Deploy (free, no card)
```bash
npx wrangler login                     # opens the browser, free Cloudflare account
npx wrangler d1 create pulse           # copy the database_id into wrangler.jsonc
npm run db:migrate:remote
npx wrangler secret put VISITOR_SALT   # paste any long random string
npx wrangler deploy                    # prints your https://pulse-analytics.<subdomain>.workers.dev URL
```
Then set `ALLOWED_SITES` in `wrangler.jsonc` to your domains and deploy again.

**Free tier headroom:** 100,000 requests/day and 100,000 D1 rows written/day, far more than a personal site needs.

## Roadmap
- [ ] Dashboard (Next.js on Vercel) on top of `/api/stats`
- [ ] Load test with k6 and publish the numbers here
- [ ] UTM campaign tracking
