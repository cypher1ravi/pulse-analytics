# Pulse Analytics

Privacy-friendly web analytics I run on my own sites. No cookies, no personal data, serverless on Google Cloud.

```
your site ── pulse.js ──▶ Cloud Run (Fastify) ──▶ Pub/Sub ──▶ BigQuery ◀── dashboard
             (sendBeacon)   validate · rate-limit      topic     (BigQuery      (coming next)
                            enrich · drop bots                    subscription)
```

## Features
- **Tiny tracker** (`tracker/pulse.js`, ~1 KB): page views, SPA navigation, custom events via `window.pulse("signup")`
- **Cookie-free unique visitors**: a daily-rotating, salted hash of IP + user agent (can't be reversed, resets every day)
- **Collector** on Fastify: JSON-schema validation, per-IP rate limiting, bot filtering, query strings stripped
- **Pub/Sub → BigQuery subscription**: no loader code, dead-letter topic for rejected rows
- **Day-partitioned BigQuery table** so dashboard queries stay tiny and free

## Run locally (no Google account needed)

```bash
npm install
cp .env.example .env
npm run dev          # http://localhost:8080, events are printed in the terminal
npm test
```

Send a test event:

```bash
curl -X POST http://localhost:8080/collect -H "Content-Type: text/plain" \
  -d '{"site":"example.com","path":"/","referrer":"https://google.com"}'
```

With Docker Desktop installed, `docker compose up` runs the collector against the official Pub/Sub emulator.

## Deploy
See [infra/setup-gcp.md](infra/setup-gcp.md). Runs inside Google Cloud's free tier.

## Roadmap
- [ ] Dashboard (Next.js on Vercel): visitors, top pages, referrers, devices, live counter
- [ ] Load test with k6 and publish the numbers here
- [ ] Country lookup (from the request, without storing IPs)
- [ ] Multi-site accounts and shareable public dashboards
