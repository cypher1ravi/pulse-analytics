import type { D1Database, D1PreparedStatement } from "@cloudflare/workers-types";
import { checkSite, type CheckResult, type Monitor } from "./check.ts";
import { findTransitions, formatAlert, sendAlert, type MonitorState } from "./alert.ts";

export type Env = {
  DB: D1Database;
  STATUS_PAGE_TITLE?: string;
  CHECK_TIMEOUT_MS?: string;
  RETRY_DELAY_MS?: string;
  UPTIME_RETENTION_DAYS?: string;
  TELEGRAM_BOT_TOKEN?: string;
  TELEGRAM_CHAT_ID?: string;
};

/**
 * Free-tier budget: each monitor costs 2 rollup writes per minute (2,880/day) and 1–2 subrequests per run.
 * 15 monitors ≈ 43k writes/day, leaving most of D1's 100k/day for analytics events.
 */
export const MAX_MONITORS = 15;

/** Hourly rollups older than this are deleted; only the last 24 h are read. */
const HOURLY_KEEP_DAYS = 2;

export type SiteStatus = {
  monitor: string;
  url: string;
  site_domain: string | null;
  up: boolean | null;
  since: string | null;
  last_checked: string | null;
  uptime_24h: number | null;
  uptime_7d: number | null;
  uptime_30d: number | null;
  avg_ms_24h: number | null;
  /** Last 30 days, one entry per day: uptime % or null when there is no data. */
  daily: { day: string; uptime: number | null }[];
};

export async function loadMonitors(db: D1Database): Promise<Monitor[]> {
  const rows = await db
    .prepare(
      "SELECT id, name, url, expect_status AS expectStatus, must_contain AS mustContain, site_domain AS siteDomain FROM monitors WHERE enabled = 1 ORDER BY id",
    )
    .all<Monitor>();
  return rows.results ?? [];
}

const pct = (up: number, total: number) => (total ? Math.round((10_000 * up) / total) / 100 : null);
const daysAgo = (now: Date, days: number) => new Date(now.getTime() - days * 86_400_000);

/** One monitoring run (called by the cron trigger every minute). Everything is written in one D1 batch. */
export async function runChecks(env: Env, monitors?: Monitor[], now = new Date()) {
  const db = env.DB;
  const list = monitors ?? (await loadMonitors(db));
  const statements: D1PreparedStatement[] = [];

  // Once an hour: prune old incidents and rollups (keeps the free 500 MB database small).
  if (now.getUTCMinutes() === 0) {
    const keep = daysAgo(now, Number(env.UPTIME_RETENTION_DAYS ?? 90));
    statements.push(
      db.prepare("DELETE FROM checks WHERE ts < ?1").bind(keep.toISOString()),
      db.prepare("DELETE FROM checks_daily WHERE day < ?1").bind(keep.toISOString().slice(0, 10)),
      db.prepare("DELETE FROM checks_hourly WHERE hour < ?1").bind(daysAgo(now, HOURLY_KEEP_DAYS).toISOString().slice(0, 13)),
    );
  }

  if (list.length === 0) {
    if (statements.length) await db.batch(statements);
    return { results: [] as CheckResult[], transitions: [] };
  }

  const opts = { timeoutMs: Number(env.CHECK_TIMEOUT_MS ?? 10_000), retryDelayMs: Number(env.RETRY_DELAY_MS ?? 3_000) };
  const results = await Promise.all(list.map((m) => checkSite(m, opts)));

  const stateRows = await db.prepare("SELECT monitor, up, since FROM monitor_state").all<{ monitor: string; up: number; since: string }>();
  const state: Record<string, MonitorState> = Object.fromEntries(
    (stateRows.results ?? []).map((r) => [r.monitor, { up: r.up === 1, since: r.since }]),
  );
  const transitions = findTransitions(results, state);

  const rollup = (table: "checks_hourly" | "checks_daily", key: "hour" | "day") =>
    db.prepare(
      `INSERT INTO ${table} (${key}, monitor, up, n, ms_sum, ms_n) VALUES (?1, ?2, ?3, 1, ?4, ?5)
       ON CONFLICT (${key}, monitor) DO UPDATE SET
         up = up + excluded.up, n = n + 1, ms_sum = ms_sum + excluded.ms_sum, ms_n = ms_n + excluded.ms_n`,
    );
  const hourly = rollup("checks_hourly", "hour");
  const daily = rollup("checks_daily", "day");
  const incident = db.prepare(
    "INSERT INTO checks (ts, monitor, url, up, status_code, response_ms, error) VALUES (?1, ?2, ?3, 0, ?4, ?5, ?6)",
  );
  const upsertState = db.prepare(
    "INSERT INTO monitor_state (monitor, up, since) VALUES (?1, ?2, ?3) ON CONFLICT (monitor) DO UPDATE SET up = excluded.up, since = excluded.since",
  );

  for (const r of results) {
    const up = r.up ? 1 : 0;
    const ms = r.up && r.response_ms != null ? r.response_ms : 0;
    const msN = r.up && r.response_ms != null ? 1 : 0;
    statements.push(hourly.bind(r.ts.slice(0, 13), r.monitor, up, ms, msN), daily.bind(r.ts.slice(0, 10), r.monitor, up, ms, msN));
    if (!r.up) statements.push(incident.bind(r.ts, r.monitor, r.url, r.status_code, r.response_ms, r.error));
    if (!state[r.monitor] || state[r.monitor].up !== r.up) statements.push(upsertState.bind(r.monitor, up, r.ts));
  }
  statements.push(
    db.prepare("INSERT INTO uptime_meta (key, value) VALUES ('last_run', ?1) ON CONFLICT (key) DO UPDATE SET value = excluded.value").bind(now.toISOString()),
  );

  await db.batch(statements);
  await Promise.all(transitions.map((t) => sendAlert(formatAlert(t), env.TELEGRAM_BOT_TOKEN, env.TELEGRAM_CHAT_ID)));
  return { results, transitions };
}

/**
 * Data for the status page and /api/uptime: one D1 batch for all monitors, reading only rollups
 * (≈ 25 hourly + 30 daily rows per monitor).
 */
export async function getStatus(env: Env, monitors?: Monitor[], now = new Date()): Promise<SiteStatus[]> {
  const db = env.DB;
  const list = monitors ?? (await loadMonitors(db));
  if (list.length === 0) return [];

  const first30 = daysAgo(now, 29).toISOString().slice(0, 10);
  const first7 = daysAgo(now, 6).toISOString().slice(0, 10);
  const [hourRes, dayRes, stateRes, metaRes] = await db.batch<Record<string, unknown>>([
    db
      .prepare("SELECT monitor, SUM(up) AS up, SUM(n) AS n, SUM(ms_sum) AS ms_sum, SUM(ms_n) AS ms_n FROM checks_hourly WHERE hour >= ?1 GROUP BY monitor")
      .bind(daysAgo(now, 1).toISOString().slice(0, 13)),
    db.prepare("SELECT day, monitor, up, n FROM checks_daily WHERE day >= ?1").bind(first30),
    db.prepare("SELECT monitor, up, since FROM monitor_state"),
    db.prepare("SELECT value FROM uptime_meta WHERE key = 'last_run'"),
  ]);

  type Agg = { up: number; n: number; ms_sum: number; ms_n: number };
  const hours = new Map((hourRes.results as (Agg & { monitor: string })[]).map((h) => [h.monitor, h]));
  const states = new Map((stateRes.results as { monitor: string; up: number; since: string }[]).map((s) => [s.monitor, s]));
  const days = dayRes.results as { day: string; monitor: string; up: number; n: number }[];
  const lastRun = ((metaRes.results[0] as { value?: string } | undefined)?.value ?? null) as string | null;

  const calendar: string[] = [];
  for (let i = 29; i >= 0; i--) calendar.push(daysAgo(now, i).toISOString().slice(0, 10));

  return list.map((m) => {
    const mine = days.filter((d) => d.monitor === m.name);
    const byDay = new Map(mine.map((d) => [d.day, d]));
    const sum = (rows: typeof mine) => rows.reduce((a, d) => ({ up: a.up + d.up, n: a.n + d.n }), { up: 0, n: 0 });
    const w7 = sum(mine.filter((d) => d.day >= first7));
    const w30 = sum(mine);
    const h = hours.get(m.name);
    const st = states.get(m.name);

    return {
      monitor: m.name,
      url: m.url,
      site_domain: m.siteDomain ?? null,
      up: st ? st.up === 1 : null,
      since: st?.since ?? null,
      last_checked: st ? lastRun : null,
      uptime_24h: h ? pct(h.up, h.n) : null,
      uptime_7d: pct(w7.up, w7.n),
      uptime_30d: pct(w30.up, w30.n),
      avg_ms_24h: h && h.ms_n ? Math.round(h.ms_sum / h.ms_n) : null,
      daily: calendar.map((day) => {
        const d = byDay.get(day);
        return { day, uptime: d ? pct(d.up, d.n) : null };
      }),
    };
  });
}
