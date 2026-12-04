import type { D1Database } from "@cloudflare/workers-types";

type Row = Record<string, unknown>;

/**
 * Everything the dashboard needs, in one D1 round trip (batch).
 * All queries use the (site, ts) index, so they only read rows in the requested range.
 */
export async function getStats(db: D1Database, site: string, days: number, now = new Date(), tzMinutes = 0) {
  const since = new Date(now.getTime() - days * 86_400_000).toISOString();
  const where = "site = ?1 AND ts >= ?2 AND event = 'pageview'";
  const top = (col: string) =>
    db
      .prepare(`SELECT COALESCE(${col}, 'Direct / unknown') AS name, COUNT(*) AS views FROM events WHERE ${where} GROUP BY 1 ORDER BY views DESC LIMIT 10`)
      .bind(site, since);

  const sign = tzMinutes >= 0 ? "+" : "-";
  const tzModifier = `${sign}${Math.abs(tzMinutes)} minutes`;

  const [totals, daily, pages, referrers, countries, devices, browsers, events, hours] = await db.batch<Row>([
    db.prepare(`SELECT COUNT(*) AS views, COUNT(DISTINCT visitor_id) AS visitors FROM events WHERE ${where}`).bind(site, since),
    // Days are bucketed in the viewer's timezone, like the hourly chart below.
    db
      .prepare(
        `SELECT date(ts, ?3) AS day, COUNT(*) AS views, COUNT(DISTINCT visitor_id) AS visitors FROM events WHERE ${where} GROUP BY day ORDER BY day`,
      )
      .bind(site, since, tzModifier),
    top("path"),
    top("referrer"),
    top("country"),
    top("device"),
    top("browser"),
    db
      .prepare(`SELECT event AS name, COUNT(*) AS count FROM events WHERE site = ?1 AND ts >= ?2 AND event != 'pageview' GROUP BY event ORDER BY count DESC LIMIT 10`)
      .bind(site, since),
    db
      .prepare(
        `SELECT CAST(strftime('%H', ts, ?3) AS INTEGER) AS hour, COUNT(*) AS views FROM events WHERE ${where} GROUP BY hour ORDER BY hour`,
      )
      .bind(site, since, tzModifier),
  ]);

  const t = (totals.results[0] ?? {}) as { views?: number; visitors?: number };
  return {
    site,
    days,
    since,
    views: Number(t.views ?? 0),
    visitors: Number(t.visitors ?? 0),
    daily: daily.results,
    pages: pages.results,
    referrers: referrers.results,
    countries: countries.results,
    devices: devices.results,
    browsers: browsers.results,
    events: events.results,
    hours: hours.results,
  };
}

/** Live visitors: unique visitors in the last 5 minutes. */
export async function getLive(db: D1Database, site: string, now = new Date()) {
  const since = new Date(now.getTime() - 5 * 60_000).toISOString();
  const row = await db
    .prepare("SELECT COUNT(DISTINCT visitor_id) AS live FROM events WHERE site = ?1 AND ts >= ?2")
    .bind(site, since)
    .first<{ live: number }>();
  return Number(row?.live ?? 0);
}
