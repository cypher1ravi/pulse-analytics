import { test, before, after } from "node:test";
import assert from "node:assert/strict";
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { checkSite } from "../src/uptime/check.ts";
import { findTransitions, formatAlert } from "../src/uptime/alert.ts";
import { getStatus, runChecks, type Env } from "../src/uptime/monitor.ts";
import { renderStatusPage } from "../src/uptime/page.ts";
import { handleScheduled } from "../src/index.ts";
import { createTestD1 } from "./d1.ts";

let server: Server;
let base = "";
let flakyCalls = 0;
let siteBUp = true;

before(async () => {
  server = createServer((req, res) => {
    if (req.url === "/ok") return res.end("hello world");
    if (req.url === "/error") return ((res.statusCode = 500), res.end("boom"));
    if (req.url === "/slow") return setTimeout(() => res.end("late"), 500);
    if (req.url === "/flaky") return ((res.statusCode = flakyCalls++ === 0 ? 503 : 200), res.end("ok"));
    if (req.url === "/b") return ((res.statusCode = siteBUp ? 200 : 502), res.end("b"));
    res.statusCode = 404;
    res.end();
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});
after(() => server.close());

const opts = { timeoutMs: 200, retryDelayMs: 10 };

test("check: up, HTTP error, timeout, and retry on a single blip", async () => {
  const ok = await checkSite({ name: "ok", url: `${base}/ok`, mustContain: "hello" }, opts);
  assert.equal(ok.up, true);
  assert.equal(ok.status_code, 200);

  const err = await checkSite({ name: "err", url: `${base}/error` }, opts);
  assert.equal(err.up, false);
  assert.equal(err.error, "HTTP 500");

  const slow = await checkSite({ name: "slow", url: `${base}/slow` }, opts);
  assert.equal(slow.up, false);
  assert.match(slow.error ?? "", /timeout/);

  const flaky = await checkSite({ name: "flaky", url: `${base}/flaky` }, opts);
  assert.equal(flaky.up, true, "one failed request followed by success must not count as down");
});

test("alerts only fire on state changes", () => {
  const ts = new Date().toISOString();
  const down = { ts, monitor: "A", url: "u", up: false, status_code: 500, response_ms: 10, error: "HTTP 500" };
  const up = { ...down, monitor: "B", up: true, status_code: 200, error: null };
  assert.deepEqual(findTransitions([down, up], {}).map((t) => t.result.monitor), ["A"]);
  assert.equal(findTransitions([down], { A: { up: false, since: ts } }).length, 0);
  const back = findTransitions([{ ...down, up: true, error: null }], {
    A: { up: false, since: new Date(Date.now() - 5 * 60_000).toISOString() },
  });
  assert.match(formatAlert(back[0]), /back UP after 5 min/);
});

test("cron run stores history, tracks state, alerts once per change, and feeds the status page", async () => {
  const db = createTestD1();
  const env = { DB: db as unknown as Env["DB"], CHECK_TIMEOUT_MS: "200", RETRY_DELAY_MS: "10" } as Env;
  const sites = [
    { name: "Site A", url: `${base}/ok` },
    { name: "Site B", url: `${base}/b` },
  ];

  siteBUp = true;
  let run = await runChecks(env, sites);
  assert.equal(run.transitions.length, 0, "first run with everything up is silent");

  siteBUp = false;
  run = await runChecks(env, sites);
  assert.deepEqual(run.transitions.map((t) => t.result.monitor), ["Site B"]);

  run = await runChecks(env, sites);
  assert.equal(run.transitions.length, 0, "still down: no repeat alert");

  siteBUp = true;
  run = await runChecks(env, sites);
  assert.equal(run.transitions.length, 1);
  assert.equal(run.transitions[0].result.up, true);

  // Only failures are kept as raw rows (the incident log); every check is counted in the rollups.
  const rows = db.sqlite.prepare("SELECT COUNT(*) AS n FROM checks").get() as { n: number };
  assert.equal(rows.n, 2);
  const counted = db.sqlite.prepare("SELECT SUM(n) AS n FROM checks_daily").get() as { n: number };
  assert.equal(counted.n, 8);

  const status = await getStatus(env, sites);
  const b = status.find((s) => s.monitor === "Site B")!;
  assert.equal(b.up, true);
  assert.equal(b.uptime_24h, 50);
  assert.equal(status.find((s) => s.monitor === "Site A")!.uptime_24h, 100);
  assert.equal(b.daily.length, 30);
  assert.equal(b.daily.at(-1)!.uptime, 50);

  const html = renderStatusPage("Test <services>", status);
  assert.match(html, /All systems operational/);
  assert.match(html, /Test &lt;services&gt;/, "title is HTML-escaped");
});

test("hourly run prunes history older than the retention window", async () => {
  const db = createTestD1();
  const env = { DB: db as unknown as Env["DB"], UPTIME_RETENTION_DAYS: "30", CHECK_TIMEOUT_MS: "200", RETRY_DELAY_MS: "10" } as Env;
  db.sqlite
    .prepare("INSERT INTO checks (ts, monitor, url, up) VALUES (?, 'Old', 'u', 1)")
    .run(new Date(Date.now() - 40 * 86_400_000).toISOString());
  const onTheHour = new Date();
  onTheHour.setUTCMinutes(0);
  await runChecks(env, [{ name: "Site A", url: `${base}/ok` }], onTheHour);
  const old = db.sqlite.prepare("SELECT COUNT(*) AS n FROM checks WHERE monitor = 'Old'").get() as { n: number };
  assert.equal(old.n, 0);
});

test("scheduled handler: runs checks every call, analytics cleanup only at 03:00 UTC, check prune only at minute 0", async () => {
  const db = createTestD1();
  const env = {
    DB: db as unknown as Env["DB"],
    RETENTION_DAYS: "30",
    UPTIME_RETENTION_DAYS: "30",
    CHECK_TIMEOUT_MS: "200",
    RETRY_DELAY_MS: "10",
  } as Env;

  // Ages are relative to the fixed scheduled times below, not the real clock,
  // so the test gives the same result whatever day it runs.
  const day0 = new Date("2026-11-21T00:00:00.000Z").getTime();
  const fortyDaysEarlier = new Date(day0 - 40 * 86_400_000).toISOString();

  // Insert old analytics event (> 30 days) and recent analytics event
  const insertEvent = db.sqlite.prepare(
    "INSERT INTO events (ts, site, path, event, visitor_id) VALUES (?, 'example.com', '/', 'pageview', 'x')",
  );
  insertEvent.run(fortyDaysEarlier);
  insertEvent.run(new Date(day0).toISOString());

  // Insert old check (> 30 days)
  const insertCheck = db.sqlite.prepare(
    "INSERT INTO checks (ts, monitor, url, up) VALUES (?, 'OldMonitor', 'https://example.com', 1)",
  );
  insertCheck.run(fortyDaysEarlier);

  // Disable seed monitors in D1 for this test so it doesn't make external network requests
  db.sqlite.prepare("UPDATE monitors SET enabled = 0").run();

  // 1. Regular run: 14:15 UTC
  const t1415 = new Date("2026-11-21T14:15:00.000Z").getTime();
  await handleScheduled({ scheduledTime: t1415 }, env);

  // Checks prune should NOT have run (minute is 15)
  assert.equal(
    (db.sqlite.prepare("SELECT COUNT(*) AS n FROM checks WHERE monitor = 'OldMonitor'").get() as { n: number }).n,
    1,
  );
  // Analytics cleanup should NOT have run (hour is 14)
  assert.equal(
    (db.sqlite.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n,
    2,
  );

  // 2. Minute 0 run, but not 03:00 UTC: 14:00 UTC
  const t1400 = new Date("2026-11-21T14:00:00.000Z").getTime();
  await handleScheduled({ scheduledTime: t1400 }, env);

  // Checks prune SHOULD have run (minute is 0)
  assert.equal(
    (db.sqlite.prepare("SELECT COUNT(*) AS n FROM checks WHERE monitor = 'OldMonitor'").get() as { n: number }).n,
    0,
  );
  // Analytics cleanup should NOT have run (hour is 14, not 03:00)
  assert.equal(
    (db.sqlite.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n,
    2,
  );

  // 3. 03:00 UTC run
  const t0300 = new Date("2026-11-21T03:00:00.000Z").getTime();
  await handleScheduled({ scheduledTime: t0300 }, env);

  // Analytics cleanup SHOULD have run (deleted the event older than 30 days)
  assert.equal(
    (db.sqlite.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n,
    1,
  );
});

test("hourly run also prunes old rollups, and status reads rollups only", async () => {
  const db = createTestD1();
  const env = { DB: db as unknown as Env["DB"], UPTIME_RETENTION_DAYS: "30", CHECK_TIMEOUT_MS: "200", RETRY_DELAY_MS: "10" } as Env;
  const now = new Date();
  now.setUTCMinutes(0);
  const old = new Date(now.getTime() - 40 * 86_400_000).toISOString();
  db.sqlite.prepare("INSERT INTO checks_daily (day, monitor, up, n) VALUES (?, 'Site A', 1, 1)").run(old.slice(0, 10));
  db.sqlite.prepare("INSERT INTO checks_hourly (hour, monitor, up, n) VALUES (?, 'Site A', 1, 1)").run(old.slice(0, 13));

  const sites = [{ name: "Site A", url: `${base}/ok` }];
  await runChecks(env, sites, now);
  const count = (t: string) => (db.sqlite.prepare(`SELECT COUNT(*) AS n FROM ${t}`).get() as { n: number }).n;
  assert.equal(count("checks_daily"), 1, "old daily rollup removed, today's kept");
  assert.equal(count("checks_hourly"), 1, "old hourly rollup removed, this hour kept");

  const [a] = await getStatus(env, sites, now);
  assert.equal(a.up, true);
  assert.equal(a.uptime_30d, 100);
  assert.ok(a.avg_ms_24h != null && a.avg_ms_24h >= 0);
  assert.equal(a.last_checked, now.toISOString());
});
