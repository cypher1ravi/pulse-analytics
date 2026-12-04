import { Hono } from "hono";
import { cors } from "hono/cors";
import type { D1Database, Queue } from "@cloudflare/workers-types";
import { cleanReferrer, dailyVisitorId, normaliseSite, parseUserAgent } from "./enrich.ts";
import { recordEvent, type EventRow } from "./events.ts";
import { parseCollect } from "./validate.ts";
import { getLive, getStats } from "./stats.ts";
import { getStatus, MAX_MONITORS } from "./uptime/monitor.ts";
import { renderStatusPage } from "./uptime/page.ts";

export type Env = {
  DB: D1Database;
  /** Optional: when bound, /collect queues events and the consumer writes them in batches. */
  EVENTS_QUEUE?: Queue<EventRow>;
  PUBLIC_STATS?: string;
  RETENTION_DAYS?: string;
  UPTIME_RETENTION_DAYS?: string;
  CHECK_TIMEOUT_MS?: string;
  RETRY_DELAY_MS?: string;
  STATUS_PAGE_TITLE?: string;
  VISITOR_SALT?: string;
  STATS_TOKEN?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
  ADMIN_TOKEN?: string;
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

// In-memory 60s cache for tracked domains so /collect doesn't hit D1 on every request
let cachedSites: { domains: string[]; expires: number } | null = null;

export function clearSitesCache() {
  cachedSites = null;
}

export async function getTrackedSites(db: D1Database, now = Date.now()): Promise<string[]> {
  if (cachedSites && cachedSites.expires > now) {
    return cachedSites.domains;
  }
  const rows = await db.prepare("SELECT domain FROM sites").all<{ domain: string }>();
  const domains = (rows.results ?? []).map((r) => normaliseSite(r.domain)).filter(Boolean);
  cachedSites = { domains, expires: now + 60_000 };
  return domains;
}

const HOSTNAME = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z]{2,63}$/;
const tooMany = (c: { json(data: unknown, status?: 400): Response }) =>
  c.json({ error: `Maximum of ${MAX_MONITORS} enabled monitors reached (Cloudflare free-tier budget)` }, 400);

async function enabledMonitorCount(db: D1Database) {
  return (await db.prepare("SELECT COUNT(*) AS c FROM monitors WHERE enabled = 1").first<number>("c")) ?? 0;
}

/** Validates the optional monitor rules shared by POST and PATCH. Returns an error message or null. */
function badRules(expectStatus: unknown, mustContain: unknown): string | null {
  if (expectStatus != null && (!Number.isInteger(expectStatus) || (expectStatus as number) < 100 || (expectStatus as number) > 599))
    return "expectStatus must be an integer between 100 and 599";
  if (mustContain != null && (typeof mustContain !== "string" || mustContain.length === 0 || mustContain.length > 200))
    return "mustContain must be text of 1–200 characters";
  return null;
}

function validMonitorUrl(raw: string) {
  try {
    const u = new URL(raw);
    return u.protocol === "https:" && !u.username && !u.password && raw.length <= 2048 ? u.toString() : null;
  } catch {
    return null;
  }
}

function getBearerToken(c: { req: { header(name: string): string | undefined } }): string | null {
  const auth = c.req.header("authorization");
  if (!auth) return null;
  const match = auth.match(/^Bearer\s+(.+)$/i);
  return match ? match[1].trim() : null;
}

function timingSafeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  let out = 0;
  for (let i = 0; i < a.length; i++) {
    out |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return out === 0;
}

function requireAdmin(c: { env: Env; req: { header(name: string): string | undefined }; json(data: unknown, status?: number): Response }) {
  if (!c.env.ADMIN_TOKEN) {
    return c.json({ error: "Admin API is disabled (ADMIN_TOKEN not configured)" }, 403);
  }
  const token = getBearerToken(c);
  if (!token || !timingSafeEqual(token, c.env.ADMIN_TOKEN)) {
    return c.json({ error: "unauthorized" }, 401);
  }
  return null;
}

export function createApp() {
  const app = new Hono<{ Bindings: Env }>();

  app.get("/", (c) =>
    c.json({
      name: "pulse-analytics",
      endpoints: [
        "GET /dashboard/",
        "GET /status",
        "POST /collect",
        "GET /api/stats?site=&days=&tz=",
        "GET /api/live?site=",
        "GET /api/sites",
        "GET /api/uptime",
        "GET /pulse.js",
      ],
    }),
  );
  app.get("/healthz", (c) => c.json({ ok: true }));

  // Public server-rendered status page
  app.get("/status", async (c) => {
    const status = await getStatus(c.env);
    c.header("cache-control", "public, max-age=30");
    return c.html(renderStatusPage(c.env.STATUS_PAGE_TITLE ?? "Ravindra's services", status));
  });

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

    // Site allow-list from sites table (cached for 60 s). If table is empty, allow all (dev only).
    const tracked = await getTrackedSites(c.env.DB);
    if (tracked.length > 0 && !tracked.includes(site)) {
      return c.json({ error: "site not allowed" }, 403);
    }

    const ua = c.req.header("user-agent") ?? "";
    const { device, browser, isBot } = parseUserAgent(ua);
    if (isBot) return c.body(null, 204);

    // Cloudflare adds the visitor's country to every request. We keep only the 2-letter code.
    const country = (c.req.raw as unknown as { cf?: { country?: string } }).cf?.country ?? null;

    // Everything personal is resolved here: the IP and user agent never leave this request.
    const row: EventRow = {
      event_id: crypto.randomUUID(),
      ts: new Date().toISOString(), // time of the visit, not of the (later) batch write
      site,
      path: input.path.split("?")[0].split("#")[0].slice(0, 512), // drop query strings (may contain personal data)
      event: input.event,
      referrer: cleanReferrer(input.referrer, site),
      country,
      device,
      browser,
      screen_w: input.screen_w,
      visitor_id: await dailyVisitorId(c.env.VISITOR_SALT ?? "dev-only-salt", site, ip, ua),
    };
    await recordEvent(c.env, row); // queue → batched D1 writes; falls back to a direct write

    return c.body(null, 202);
  });

  // CORS for /api/*
  app.use("/api/*", cors({ origin: "*", allowMethods: ["GET", "POST", "PATCH", "DELETE", "OPTIONS"] }));

  // Read API auth: Public when PUBLIC_STATS=true, otherwise needs ?token= or a Bearer token.
  app.use("/api/*", async (c, next) => {
    // Non-GET requests are write operations protected by their own admin checks
    if (c.req.method.toUpperCase() !== "GET") return next();

    if (c.env.PUBLIC_STATS === "true") return next();
    const token = c.req.query("token") ?? c.req.header("authorization")?.replace(/^Bearer\s+/i, "");
    if (!c.env.STATS_TOKEN || token !== c.env.STATS_TOKEN) return c.json({ error: "unauthorized" }, 401);
    return next();
  });

  app.get("/api/stats", async (c) => {
    const site = normaliseSite(c.req.query("site") ?? "");
    if (!site) return c.json({ error: "site is required" }, 400);
    const days = Math.min(Math.max(Number(c.req.query("days") ?? 30) || 30, 1), 365);
    const rawTz = Number(c.req.query("tz") ?? 0);
    const tz = Math.min(Math.max(Number.isFinite(rawTz) ? Math.trunc(rawTz) : 0, -720), 840);
    c.header("cache-control", "public, max-age=60");
    return c.json(await getStats(c.env.DB, site, days, undefined, tz));
  });

  app.get("/api/live", async (c) => {
    const site = normaliseSite(c.req.query("site") ?? "");
    if (!site) return c.json({ error: "site is required" }, 400);
    return c.json({ site, live: await getLive(c.env.DB, site) });
  });

  // Uptime JSON API
  app.get("/api/uptime", async (c) => {
    const status = await getStatus(c.env);
    c.header("cache-control", "public, max-age=30");
    return c.json({ updated: new Date().toISOString(), monitors: status });
  });

  // GET /api/sites: List sites with their monitors
  app.get("/api/sites", async (c) => {
    const [sitesRes, monitorsRes] = await c.env.DB.batch<Record<string, unknown>>([
      c.env.DB.prepare("SELECT domain, name, created_at FROM sites ORDER BY created_at ASC"),
      c.env.DB.prepare(
        "SELECT id, name, url, expect_status, must_contain, site_domain, enabled, created_at FROM monitors ORDER BY id ASC",
      ),
    ]);

    const allMonitors = (monitorsRes.results ?? []) as {
      id: number;
      name: string;
      url: string;
      expect_status: number | null;
      must_contain: string | null;
      site_domain: string | null;
      enabled: number;
      created_at: string;
    }[];

    const monitorsByDomain = new Map<string, typeof allMonitors>();
    const unassigned: typeof allMonitors = [];

    for (const m of allMonitors) {
      if (m.site_domain) {
        const list = monitorsByDomain.get(m.site_domain) ?? [];
        list.push(m);
        monitorsByDomain.set(m.site_domain, list);
      } else {
        unassigned.push(m);
      }
    }

    const sites = ((sitesRes.results ?? []) as { domain: string; name: string; created_at: string }[]).map((s) => ({
      domain: s.domain,
      name: s.name,
      created_at: s.created_at,
      monitors: monitorsByDomain.get(s.domain) ?? [],
    }));

    c.header("cache-control", "public, max-age=30");
    return c.json({ sites, unassigned_monitors: unassigned });
  });

  // POST /api/sites: Create site + default monitor (admin)
  app.post("/api/sites", async (c) => {
    const authErr = requireAdmin(c);
    if (authErr) return authErr;

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON" }, 400);
    }

    // Accept a pasted URL too: "https://www.Example.com/path" → "example.com"
    const rawDomain = typeof body?.domain === "string" ? body.domain.trim().replace(/^[a-z]+:\/\//i, "").split(/[/?#]/)[0] : "";
    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const domain = normaliseSite(rawDomain);

    if (!HOSTNAME.test(domain)) return c.json({ error: "domain must be a hostname like example.com" }, 400);
    if (!name || name.length > 100) return c.json({ error: "name is required (max 100 characters)" }, 400);

    // 409 if site exists
    const existing = await c.env.DB.prepare("SELECT domain FROM sites WHERE domain = ?1").bind(domain).first();
    if (existing) {
      return c.json({ error: "site already exists" }, 409);
    }

    const nowIso = new Date().toISOString();
    const shouldCreateMonitor = body?.monitor !== false;

    if (shouldCreateMonitor && (await enabledMonitorCount(c.env.DB)) >= MAX_MONITORS) return tooMany(c);

    const stmts = [
      c.env.DB.prepare("INSERT INTO sites (domain, name, created_at) VALUES (?1, ?2, ?3)").bind(domain, name, nowIso),
    ];

    if (shouldCreateMonitor) {
      let monitorName = name;
      const existingMon = await c.env.DB.prepare("SELECT id FROM monitors WHERE name = ?1").bind(monitorName).first();
      if (existingMon) {
        monitorName = `${name} (${domain})`;
      }
      stmts.push(
        c.env.DB.prepare(
          "INSERT INTO monitors (name, url, expect_status, must_contain, site_domain, enabled, created_at) VALUES (?1, ?2, NULL, NULL, ?3, 1, ?4)",
        ).bind(monitorName, `https://${domain}/`, domain, nowIso),
      );
    }

    await c.env.DB.batch(stmts);
    clearSitesCache();

    return c.json({ ok: true, site: { domain, name, created_at: nowIso } }, 201);
  });

  // DELETE /api/sites/:domain: Delete site + monitors + monitor_state (admin)
  app.delete("/api/sites/:domain", async (c) => {
    const authErr = requireAdmin(c);
    if (authErr) return authErr;

    const domain = normaliseSite(c.req.param("domain") ?? "");
    if (!domain) return c.json({ error: "domain is required" }, 400);

    const mons = await c.env.DB.prepare("SELECT name FROM monitors WHERE site_domain = ?1").bind(domain).all<{ name: string }>();
    const monitorNames = (mons.results ?? []).map((m) => m.name);

    const stmts: ReturnType<typeof c.env.DB.prepare>[] = [];
    for (const mName of monitorNames) {
      stmts.push(c.env.DB.prepare("DELETE FROM monitor_state WHERE monitor = ?1").bind(mName));
    }
    stmts.push(c.env.DB.prepare("DELETE FROM monitors WHERE site_domain = ?1").bind(domain));
    stmts.push(c.env.DB.prepare("DELETE FROM sites WHERE domain = ?1").bind(domain));

    await c.env.DB.batch(stmts);
    clearSitesCache();

    return c.json({ ok: true, deleted: domain, message: "Site and monitors deleted. Analytics events are kept." });
  });

  // POST /api/monitors: Add monitor (admin)
  app.post("/api/monitors", async (c) => {
    const authErr = requireAdmin(c);
    if (authErr) return authErr;

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON" }, 400);
    }

    const name = typeof body?.name === "string" ? body.name.trim() : "";
    const url = validMonitorUrl(typeof body?.url === "string" ? body.url.trim() : "");
    const expectStatus = body?.expectStatus ?? null;
    const mustContain = body?.mustContain === "" ? null : (body?.mustContain ?? null);
    const siteDomain = typeof body?.siteDomain === "string" && body.siteDomain ? normaliseSite(body.siteDomain) : null;

    if (!name || name.length > 100) return c.json({ error: "name is required (max 100 characters)" }, 400);
    if (!url) return c.json({ error: "url must be a valid https:// address" }, 400);
    const ruleError = badRules(expectStatus, mustContain);
    if (ruleError) return c.json({ error: ruleError }, 400);
    if ((await enabledMonitorCount(c.env.DB)) >= MAX_MONITORS) return tooMany(c);

    const existing = await c.env.DB.prepare("SELECT id FROM monitors WHERE name = ?1").bind(name).first();
    if (existing) {
      return c.json({ error: "Monitor name already exists" }, 409);
    }

    if (siteDomain) {
      const site = await c.env.DB.prepare("SELECT domain FROM sites WHERE domain = ?1").bind(siteDomain).first();
      if (!site) return c.json({ error: "siteDomain not found" }, 400);
    }

    const nowIso = new Date().toISOString();
    const res = await c.env.DB.prepare(
      "INSERT INTO monitors (name, url, expect_status, must_contain, site_domain, enabled, created_at) VALUES (?1, ?2, ?3, ?4, ?5, 1, ?6)",
    )
      .bind(name, url, expectStatus, mustContain, siteDomain, nowIso)
      .run();

    return c.json(
      {
        ok: true,
        monitor: {
          id: res.meta.last_row_id,
          name,
          url,
          expectStatus,
          mustContain,
          siteDomain,
          enabled: 1,
          created_at: nowIso,
        },
      },
      201,
    );
  });

  // PATCH /api/monitors/:id: Update monitor (admin)
  app.patch("/api/monitors/:id", async (c) => {
    const authErr = requireAdmin(c);
    if (authErr) return authErr;

    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: "invalid id" }, 400);

    let body: any;
    try {
      body = await c.req.json();
    } catch {
      return c.json({ error: "invalid JSON" }, 400);
    }

    const current = await c.env.DB.prepare("SELECT id, enabled FROM monitors WHERE id = ?1").bind(id).first<{
      id: number;
      enabled: number;
    }>();
    if (!current) return c.json({ error: "monitor not found" }, 404);

    if (body?.enabled !== undefined && typeof body.enabled !== "boolean") return c.json({ error: "enabled must be true or false" }, 400);
    const ruleError = badRules(body?.expectStatus, body?.mustContain === "" ? null : body?.mustContain);
    if (ruleError) return c.json({ error: ruleError }, 400);
    if (body?.enabled === true && current.enabled === 0 && (await enabledMonitorCount(c.env.DB)) >= MAX_MONITORS) return tooMany(c);

    const updates: string[] = [];
    const params: (string | number | null)[] = [];

    if (body.enabled !== undefined) {
      updates.push(`enabled = ?${params.length + 1}`);
      params.push(body.enabled ? 1 : 0);
    }
    if (body.expectStatus !== undefined) {
      updates.push(`expect_status = ?${params.length + 1}`);
      params.push(body.expectStatus);
    }
    if (body.mustContain !== undefined) {
      updates.push(`must_contain = ?${params.length + 1}`);
      params.push(body.mustContain === "" ? null : body.mustContain);
    }

    if (updates.length > 0) {
      params.push(id);
      await c.env.DB.prepare(`UPDATE monitors SET ${updates.join(", ")} WHERE id = ?${params.length}`)
        .bind(...params)
        .run();
    }

    return c.json({ ok: true });
  });

  // DELETE /api/monitors/:id: Delete monitor (admin)
  app.delete("/api/monitors/:id", async (c) => {
    const authErr = requireAdmin(c);
    if (authErr) return authErr;

    const id = Number(c.req.param("id"));
    if (!Number.isInteger(id) || id <= 0) return c.json({ error: "invalid id" }, 400);

    const mon = await c.env.DB.prepare("SELECT name FROM monitors WHERE id = ?1").bind(id).first<{ name: string }>();
    if (!mon) return c.json({ error: "monitor not found" }, 404);

    await c.env.DB.batch([
      c.env.DB.prepare("DELETE FROM monitor_state WHERE monitor = ?1").bind(mon.name),
      c.env.DB.prepare("DELETE FROM monitors WHERE id = ?1").bind(id),
    ]);

    return c.json({ ok: true, deleted: id });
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
