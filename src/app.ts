import { Hono } from "hono";
import { cors } from "hono/cors";
import type { D1Database } from "@cloudflare/workers-types";
import { cleanReferrer, dailyVisitorId, normaliseSite, parseUserAgent } from "./enrich.ts";
import { parseCollect } from "./validate.ts";
import { getLive, getStats } from "./stats.ts";

export type Env = {
  DB: D1Database;
  ALLOWED_SITES?: string;
  PUBLIC_STATS?: string;
  RETENTION_DAYS?: string;
  VISITOR_SALT?: string;
  STATS_TOKEN?: string;
};

const RATE_LIMIT_PER_MIN = 60;
// Best-effort per-IP limit. Kept per Worker instance; good enough to stop a single noisy client.
const hits = new Map<string, { count: number; reset: number }>();

function rateLimited(ip: string, now = Date.now()) {
  const h = hits.get(ip);
  if (!h || h.reset < now) {
    if (hits.size > 5000) hits.clear();
    hits.set(ip, { count: 1, reset: now + 60_000 });
    return false;
  }
  return ++h.count > RATE_LIMIT_PER_MIN;
}

const allowedSites = (env: Env) =>
  (env.ALLOWED_SITES ?? "")
    .split(",")
    .map((s) => normaliseSite(s))
    .filter(Boolean);

export function createApp() {
  const app = new Hono<{ Bindings: Env }>();

  app.get("/", (c) => c.json({ name: "pulse-analytics", endpoints: ["POST /collect", "GET /api/stats?site=&days=", "GET /api/live?site=", "GET /pulse.js"] }));
  app.get("/healthz", (c) => c.json({ ok: true }));

  // The tracker sends JSON as text/plain (sendBeacon) to avoid CORS preflights.
  app.use("/collect", cors({ origin: "*", allowMethods: ["POST"] }));
  app.post("/collect", async (c) => {
    const ip = c.req.header("cf-connecting-ip") ?? c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ?? "0.0.0.0";
    if (rateLimited(ip)) return c.body(null, 429);

    let raw: unknown;
    try {
      raw = JSON.parse(await c.req.text());
    } catch {
      return c.json({ error: "invalid JSON" }, 400);
    }
    const input = parseCollect(raw);
    if (!input) return c.json({ error: "invalid payload" }, 400);

    const site = normaliseSite(input.site);
    const allowed = allowedSites(c.env);
    if (allowed.length && !allowed.includes(site)) return c.json({ error: "site not allowed" }, 403);

    const ua = c.req.header("user-agent") ?? "";
    const { device, browser, isBot } = parseUserAgent(ua);
    if (isBot) return c.body(null, 204);

    // Cloudflare adds the visitor's country to every request. We keep only the 2-letter code.
    const country = (c.req.raw as unknown as { cf?: { country?: string } }).cf?.country ?? null;

    await c.env.DB.prepare(
      "INSERT INTO events (ts, site, path, event, referrer, country, device, browser, screen_w, visitor_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10)",
    )
      .bind(
        new Date().toISOString(),
        site,
        input.path.split("?")[0].split("#")[0].slice(0, 512), // drop query strings (may contain personal data)
        input.event,
        cleanReferrer(input.referrer, site),
        country,
        device,
        browser,
        input.screen_w,
        await dailyVisitorId(c.env.VISITOR_SALT ?? "dev-only-salt", site, ip, ua),
      )
      .run();

    return c.body(null, 202);
  });

  // Read API for the dashboard. Public when PUBLIC_STATS=true, otherwise needs ?token= or a Bearer token.
  app.use("/api/*", cors({ origin: "*", allowMethods: ["GET"] }));
  app.use("/api/*", async (c, next) => {
    if (c.env.PUBLIC_STATS === "true") return next();
    const token = c.req.query("token") ?? c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
    if (!c.env.STATS_TOKEN || token !== c.env.STATS_TOKEN) return c.json({ error: "unauthorized" }, 401);
    return next();
  });

  app.get("/api/stats", async (c) => {
    const site = normaliseSite(c.req.query("site") ?? "");
    if (!site) return c.json({ error: "site is required" }, 400);
    const days = Math.min(Math.max(Number(c.req.query("days") ?? 30) || 30, 1), 365);
    c.header("cache-control", "public, max-age=60");
    return c.json(await getStats(c.env.DB, site, days));
  });

  app.get("/api/live", async (c) => {
    const site = normaliseSite(c.req.query("site") ?? "");
    if (!site) return c.json({ error: "site is required" }, 400);
    return c.json({ site, live: await getLive(c.env.DB, site) });
  });

  return app;
}

/** Daily cron: remove events older than RETENTION_DAYS. */
export async function cleanup(env: Env, now = new Date()) {
  const days = Number(env.RETENTION_DAYS ?? 400);
  const cutoff = new Date(now.getTime() - days * 86_400_000).toISOString();
  const res = await env.DB.prepare("DELETE FROM events WHERE ts < ?1").bind(cutoff).run();
  return res.meta.changes ?? 0;
}
