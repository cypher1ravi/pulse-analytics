# Working on this repo

Read [docs/CONTEXT.md](docs/CONTEXT.md) first: architecture, data model, decisions, deployment and operations.

## Rules
- **Privacy is the product.** Never store IP addresses, full referrer URLs, query strings or anything that identifies a person. Any new field must be anonymous by design.
- **Stay inside Cloudflare's free tier.** Every new query must filter on `site` and `ts` (uses the `(site, ts)` index) or `(monitor, ts)`. Avoid per-request work that multiplies D1 writes.
- **Event pipeline** (`src/events.ts`): anonymise in `/collect` before queueing (never put IPs or user agents in a message); keep writes idempotent (`event_id` + `INSERT OR IGNORE`); keep the direct-write fallback.
- **15-monitor cap** (`MAX_MONITORS` in `src/uptime/monitor.ts`): D1 write budget (2 rollup writes per monitor per minute) and 50 subrequests per invocation.
- **Never scan raw uptime history for reads.** Status comes from `checks_hourly` / `checks_daily`; `checks` holds failures only.
- **Admin token.** All mutations to sites and monitors require `ADMIN_TOKEN` authentication with constant-time comparison, and return 403 when unset.
- **Alert on transition only.** Telegram alerts fire strictly when a monitor transitions between up and down, never on repeated down or up checks.
- **Schema changes** go in a new `migrations/000N_<name>.sql`. Never edit an applied migration.
- **Secrets** (`VISITOR_SALT`, `ADMIN_TOKEN`, `STATS_TOKEN`, `TELEGRAM_BOT_TOKEN`, `TELEGRAM_CHAT_ID`) are set with `npx wrangler secret put` and never committed. No `.env`, `.dev.vars` or tokens in git.
- Keep `src/` free of Node-only APIs (it runs on the Workers runtime). Node APIs are fine in `test/`.
- Keep the tracker (`public/pulse.js`) tiny, dependency-free, and safe on any site (no globals except `window.pulse`).

## Before finishing a change
```bash
npm test
npm run typecheck
npx wrangler deploy --dry-run --outdir .wrangler/dry   # bundles without uploading
```

## Commits
- Author: the repo owner's git identity. No AI or co-author attribution lines in commit messages.
- Short imperative subject; bullet details in the body when useful.
- Deploy (`npx wrangler deploy`) only after tests and typecheck pass.
