import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, createApp, clearSitesCache, type Env } from "../src/app.ts";
import { createTestD1 } from "./d1.ts";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";

function setup(vars: Partial<Env> = {}) {
  clearSitesCache();
  const db = createTestD1();
  db.sqlite
    .prepare("INSERT OR IGNORE INTO sites (domain, name, created_at) VALUES ('example.com', 'Example', '2026-11-21T00:00:00.000Z')")
    .run();
  const env = { DB: db as unknown as Env["DB"], PUBLIC_STATS: "true", VISITOR_SALT: "test", ...vars } as Env;
  const app = createApp();
  const collect = (body: unknown, ua = CHROME, ip = "1.2.3.4") =>
    app.request(
      "/collect",
      { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body), headers: { "content-type": "text/plain", "user-agent": ua, "cf-connecting-ip": ip } },
      env,
    );
  return { db, env, app, collect };
}

test("stats: daily and hourly buckets both use the viewer's timezone", async () => {
  const { db } = setup();
  const { getStats } = await import("../src/stats.ts");
  // 20:30 UTC on 20 Nov is 02:00 on 21 Nov in India (+330 minutes)
  db.sqlite
    .prepare("INSERT INTO events (ts, site, path, event, visitor_id) VALUES ('2026-11-20T20:30:00.000Z', 'example.com', '/', 'pageview', 'v')")
    .run();
  const now = new Date("2026-11-22T00:00:00.000Z");
  const utc = await getStats(db as unknown as Env["DB"], "example.com", 7, now, 0);
  assert.deepEqual(utc.daily.map((d) => d.day), ["2026-11-20"]);
  const ist = await getStats(db as unknown as Env["DB"], "example.com", 7, now, 330);
  assert.deepEqual(ist.daily.map((d) => d.day), ["2026-11-21"]);
  assert.deepEqual(ist.hours.map((h) => h.hour), [2]);
});

test("stores a page view sent as text/plain (sendBeacon) without any IP", async () => {
  const { db, collect } = setup();
  const res = await collect({ site: "www.Example.com", path: "/blog?utm=x#top", referrer: "https://google.com/search?q=1", screen_w: 1440 });
  assert.equal(res.status, 202);

  const rows = db.sqlite.prepare("SELECT * FROM events").all() as Record<string, unknown>[];
  assert.equal(rows.length, 1);
  assert.equal(rows[0].site, "example.com");
  assert.equal(rows[0].path, "/blog");
  assert.equal(rows[0].referrer, "google.com");
  assert.equal(rows[0].device, "desktop");
  assert.equal(rows[0].browser, "Chrome");
  assert.match(String(rows[0].visitor_id), /^[0-9a-f]{16}$/);
  assert.ok(!JSON.stringify(rows[0]).includes("1.2.3.4"), "IP must never be stored");
});

test("rejects bad input, bots and other sites", async () => {
  const { db, collect } = setup();
  assert.equal((await collect("not json")).status, 400);
  assert.equal((await collect({ path: "/" })).status, 400);
  assert.equal((await collect({ site: "example.com", path: "no-slash" })).status, 400);
  assert.equal((await collect({ site: "evil.com", path: "/" })).status, 403);
  assert.equal((await collect({ site: "example.com", path: "/" }, "Googlebot/2.1")).status, 204);
  assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n, 0);
});

test("collect site allow-list: allowed for domain in sites, 403 for not in sites, allowed for anything when sites is empty", async () => {
  const { db, app, env, collect } = setup();

  // 1. Domain in sites
  assert.equal((await collect({ site: "example.com", path: "/" })).status, 202);

  // 2. Domain NOT in sites
  assert.equal((await collect({ site: "notintable.com", path: "/" })).status, 403);

  // 3. When sites table is empty (fresh dev DB), allow any site
  clearSitesCache();
  db.sqlite.prepare("DELETE FROM monitors").run();
  db.sqlite.prepare("DELETE FROM sites").run();

  assert.equal((await collect({ site: "anydomain.com", path: "/" })).status, 202);
});

test("rate limits a single noisy client", async () => {
  const { collect } = setup();
  let last = 0;
  for (let i = 0; i < 65; i++) last = (await collect({ site: "example.com", path: "/" }, CHROME, "9.9.9.9")).status;
  assert.equal(last, 429);
});

test("stats endpoint returns totals and breakdowns", async () => {
  const { app, env, collect } = setup();
  await collect({ site: "example.com", path: "/", referrer: "https://linkedin.com/feed" }, CHROME, "1.1.1.1");
  await collect({ site: "example.com", path: "/projects" }, CHROME, "1.1.1.1");
  await collect({ site: "example.com", path: "/" }, IPHONE, "2.2.2.2");
  await collect({ site: "example.com", path: "/", event: "signup" }, IPHONE, "2.2.2.2");

  const res = await app.request("/api/stats?site=example.com&days=7", {}, env);
  assert.equal(res.status, 200);
  const s = (await res.json()) as Record<string, any>;
  assert.equal(s.views, 3);
  assert.equal(s.visitors, 2);
  assert.deepEqual(s.pages[0], { name: "/", views: 2 });
  assert.deepEqual(s.referrers.find((r: any) => r.name === "linkedin.com"), { name: "linkedin.com", views: 1 });
  assert.equal(s.devices.length, 2);
  assert.deepEqual(s.events, [{ name: "signup", count: 1 }]);
  assert.ok(Array.isArray(s.hours), "hours array must be present");
  assert.ok(s.hours.length > 0, "hours should have entries");
  assert.ok(s.hours[0].hour !== undefined && s.hours[0].views !== undefined, "hours entries must have hour and views");

  const live = (await (await app.request("/api/live?site=example.com", {}, env)).json()) as { live: number };
  assert.equal(live.live, 2);
});

test("stats can be made private with a token", async () => {
  const { app, env } = setup({ PUBLIC_STATS: "false", STATS_TOKEN: "s3cret" });
  assert.equal((await app.request("/api/stats?site=example.com", {}, env)).status, 401);
  assert.equal((await app.request("/api/stats?site=example.com&token=s3cret", {}, env)).status, 200);
});

test("cleanup removes events older than the retention window", async () => {
  const { db, env } = setup({ RETENTION_DAYS: "30" });
  const insert = db.sqlite.prepare("INSERT INTO events (ts, site, path, event, visitor_id) VALUES (?, 'example.com', '/', 'pageview', 'x')");
  insert.run(new Date(Date.now() - 40 * 86_400_000).toISOString());
  insert.run(new Date().toISOString());
  assert.equal(await cleanup(env), 1);
});

test("hours are shifted correctly by tz offset (IST +330)", async () => {
  const { db, env, app } = setup();
  const insert = db.sqlite.prepare(
    "INSERT INTO events (ts, site, path, event, visitor_id) VALUES (?, 'example.com', '/', 'pageview', 'a1b2c3d4e5f67890')",
  );
  insert.run("2026-06-15T00:30:00.000Z");
  insert.run("2026-06-15T18:00:00.000Z");
  insert.run("2026-06-15T20:30:00.000Z");

  const res = await app.request("/api/stats?site=example.com&days=365&tz=330", {}, env);
  assert.equal(res.status, 200);
  const s = (await res.json()) as Record<string, any>;
  assert.ok(Array.isArray(s.hours));

  const hourMap = new Map(s.hours.map((h: any) => [h.hour, h.views]));
  assert.equal(hourMap.get(6), 1, "00:30 UTC should map to hour 6 IST");
  assert.equal(hourMap.get(23), 1, "18:00 UTC should map to hour 23 IST");
  assert.equal(hourMap.get(2), 1, "20:30 UTC should map to hour 2 IST");
});

test("hours with negative tz offset (EST -300)", async () => {
  const { db, env, app } = setup();
  const insert = db.sqlite.prepare(
    "INSERT INTO events (ts, site, path, event, visitor_id) VALUES (?, 'example.com', '/', 'pageview', 'a1b2c3d4e5f67890')",
  );
  insert.run("2026-06-15T03:00:00.000Z");

  const res = await app.request("/api/stats?site=example.com&days=365&tz=-300", {}, env);
  assert.equal(res.status, 200);
  const s = (await res.json()) as Record<string, any>;

  const hourMap = new Map(s.hours.map((h: any) => [h.hour, h.views]));
  assert.equal(hourMap.get(22), 1, "03:00 UTC should map to hour 22 EST");
});

test("invalid tz values fall back or clamp without errors", async () => {
  const { db, env, app } = setup();
  const insert = db.sqlite.prepare(
    "INSERT INTO events (ts, site, path, event, visitor_id) VALUES (?, 'example.com', '/', 'pageview', 'a1b2c3d4e5f67890')",
  );
  insert.run(new Date().toISOString());

  const r1 = await app.request("/api/stats?site=example.com&days=7&tz=abc", {}, env);
  assert.equal(r1.status, 200);

  const r2 = await app.request("/api/stats?site=example.com&days=7&tz=99999", {}, env);
  assert.equal(r2.status, 200);

  const r3 = await app.request("/api/stats?site=example.com&days=7&tz=-99999", {}, env);
  assert.equal(r3.status, 200);
});

test("sites API: list, create, delete, auth checks", async () => {
  const { app, env, db } = setup({ ADMIN_TOKEN: "admin-secret-123" });

  // 1. GET /api/sites is accessible publicly when PUBLIC_STATS=true
  const listRes = await app.request("/api/sites", {}, env);
  assert.equal(listRes.status, 200);
  const listData = (await listRes.json()) as { sites: any[] };
  assert.ok(Array.isArray(listData.sites));
  assert.ok(listData.sites.some((s) => s.domain === "ravindrachaubey.vercel.app"));

  // 2. POST /api/sites without ADMIN_TOKEN configured → 403
  const envNoAdmin = { ...env, ADMIN_TOKEN: undefined } as Env;
  const noAdminRes = await app.request("/api/sites", { method: "POST", body: JSON.stringify({ domain: "new.com", name: "New" }) }, envNoAdmin);
  assert.equal(noAdminRes.status, 403);

  // 3. POST /api/sites with wrong token → 401
  const wrongTokenRes = await app.request(
    "/api/sites",
    { method: "POST", headers: { authorization: "Bearer wrong" }, body: JSON.stringify({ domain: "new.com", name: "New" }) },
    env,
  );
  assert.equal(wrongTokenRes.status, 401);

  // 4. POST /api/sites with invalid domain/name → 400
  const invalidDomainRes = await app.request(
    "/api/sites",
    { method: "POST", headers: { authorization: "Bearer admin-secret-123" }, body: JSON.stringify({ domain: "bad/domain", name: "New" }) },
    env,
  );
  assert.equal(invalidDomainRes.status, 400);

  // 5. POST /api/sites create success
  const createRes = await app.request(
    "/api/sites",
    { method: "POST", headers: { authorization: "Bearer admin-secret-123" }, body: JSON.stringify({ domain: "mysite.com", name: "My Site" }) },
    env,
  );
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as any;
  assert.equal(created.site.domain, "mysite.com");

  // Verify monitor was created for site
  const siteMon = db.sqlite.prepare("SELECT * FROM monitors WHERE site_domain = 'mysite.com'").get() as any;
  assert.ok(siteMon, "default monitor should be created");
  assert.equal(siteMon.url, "https://mysite.com/");

  // 6. POST duplicate site → 409
  const dupRes = await app.request(
    "/api/sites",
    { method: "POST", headers: { authorization: "Bearer admin-secret-123" }, body: JSON.stringify({ domain: "mysite.com", name: "My Site 2" }) },
    env,
  );
  assert.equal(dupRes.status, 409);

  // 7. DELETE /api/sites/:domain deletes site + monitors + state
  db.sqlite.prepare("INSERT INTO monitor_state (monitor, up, since) VALUES (?, 1, ?)").run(siteMon.name, new Date().toISOString());

  const delRes = await app.request(
    "/api/sites/mysite.com",
    { method: "DELETE", headers: { authorization: "Bearer admin-secret-123" } },
    env,
  );
  assert.equal(delRes.status, 200);
  assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS c FROM sites WHERE domain = 'mysite.com'").get() as any).c, 0);
  assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS c FROM monitors WHERE site_domain = 'mysite.com'").get() as any).c, 0);
  assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS c FROM monitor_state WHERE monitor = ?").get(siteMon.name) as any).c, 0);
});

test("sites API accepts a pasted URL and rejects non-hostnames", async () => {
  const { app, env } = setup({ ADMIN_TOKEN: "t" });
  const post = (domain: string) =>
    app.request("/api/sites", { method: "POST", headers: { authorization: "Bearer t" }, body: JSON.stringify({ domain, name: "X" }) }, env);
  const ok = await post("https://www.Mixed-Case.com/some/path?x=1");
  assert.equal(ok.status, 201);
  assert.equal(((await ok.json()) as any).site.domain, "mixed-case.com");
  for (const bad of ["localhost", "not a domain", "a..b.com", "-bad.com"]) assert.equal((await post(bad)).status, 400, bad);
});

test("monitors API: create, validate, patch, delete, monitor limit", async () => {
  const { app, env, db } = setup({ ADMIN_TOKEN: "admin-secret-123" });

  // 1. Create monitor without https:// → 400
  const badUrlRes = await app.request(
    "/api/monitors",
    { method: "POST", headers: { authorization: "Bearer admin-secret-123" }, body: JSON.stringify({ name: "Bad", url: "http://insecure.com" }) },
    env,
  );
  assert.equal(badUrlRes.status, 400);

  // 2. Create valid monitor
  const createRes = await app.request(
    "/api/monitors",
    {
      method: "POST",
      headers: { authorization: "Bearer admin-secret-123" },
      body: JSON.stringify({ name: "Custom API", url: "https://api.example.com/health", expectStatus: 200 }),
    },
    env,
  );
  assert.equal(createRes.status, 201);
  const created = (await createRes.json()) as any;
  const monId = created.monitor.id;

  // 3. Duplicate monitor name → 409
  const dupRes = await app.request(
    "/api/monitors",
    { method: "POST", headers: { authorization: "Bearer admin-secret-123" }, body: JSON.stringify({ name: "Custom API", url: "https://api2.example.com" }) },
    env,
  );
  assert.equal(dupRes.status, 409);

  // 4. PATCH monitor
  const patchRes = await app.request(
    `/api/monitors/${monId}`,
    { method: "PATCH", headers: { authorization: "Bearer admin-secret-123" }, body: JSON.stringify({ enabled: false, mustContain: "healthy" }) },
    env,
  );
  assert.equal(patchRes.status, 200);

  const updatedMon = db.sqlite.prepare("SELECT * FROM monitors WHERE id = ?").get(monId) as any;
  assert.equal(updatedMon.enabled, 0);
  assert.equal(updatedMon.must_contain, "healthy");

  // 5. DELETE monitor
  const delRes = await app.request(
    `/api/monitors/${monId}`,
    { method: "DELETE", headers: { authorization: "Bearer admin-secret-123" } },
    env,
  );
  assert.equal(delRes.status, 200);
  assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS c FROM monitors WHERE id = ?").get(monId) as any).c, 0);

  // 6. Bad rules are rejected on create and patch
  const auth = { authorization: "Bearer admin-secret-123" };
  for (const body of [
    { name: "X1", url: "https://x.com", expectStatus: "abc" },
    { name: "X2", url: "https://x.com", expectStatus: 99 },
    { name: "X3", url: "https://x.com", mustContain: 5 },
    { name: "X4", url: "https://user:pw@x.com" },
    { name: "X5", url: "https://" },
  ]) {
    const r = await app.request("/api/monitors", { method: "POST", headers: auth, body: JSON.stringify(body) }, env);
    assert.equal(r.status, 400, JSON.stringify(body));
  }
  const seedId = (db.sqlite.prepare("SELECT id FROM monitors ORDER BY id LIMIT 1").get() as any).id;
  for (const body of [{ expectStatus: "abc" }, { enabled: "yes" }, { mustContain: "x".repeat(201) }]) {
    const r = await app.request(`/api/monitors/${seedId}`, { method: "PATCH", headers: auth, body: JSON.stringify(body) }, env);
    assert.equal(r.status, 400, JSON.stringify(body));
  }

  // 7. Max 15 enabled monitors (free-tier write budget)
  // Seed already has 4 monitors. Add 11 more enabled monitors to reach 15.
  for (let i = 1; i <= 11; i++) {
    db.sqlite
      .prepare("INSERT INTO monitors (name, url, enabled, created_at) VALUES (?, 'https://test.com', 1, ?)")
      .run(`LimitMon${i}`, new Date().toISOString());
  }

  // 16th enabled monitor must be rejected with 400
  const overLimitRes = await app.request(
    "/api/monitors",
    { method: "POST", headers: { authorization: "Bearer admin-secret-123" }, body: JSON.stringify({ name: "Monitor 16", url: "https://sixteen.com" }) },
    env,
  );
  assert.equal(overLimitRes.status, 400);
  const overLimitData = (await overLimitRes.json()) as any;
  assert.match(overLimitData.error, /15 enabled monitors/);
});

test("GET /status returns HTML with escaped names and GET /api/uptime returns monitors", async () => {
  const { app, env, db } = setup();

  // Insert a monitor with malicious characters to test HTML escaping
  db.sqlite
    .prepare("INSERT INTO monitors (name, url, enabled, created_at) VALUES (?, 'https://safe.com', 1, ?)")
    .run('<script>alert("xss")</script>', new Date().toISOString());

  const statusHtmlRes = await app.request("/status", {}, env);
  assert.equal(statusHtmlRes.status, 200);
  const html = await statusHtmlRes.text();
  assert.match(html, /&lt;script&gt;alert\(&quot;xss&quot;\)&lt;\/script&gt;/);
  assert.ok(!html.includes("<script>alert("));

  const uptimeRes = await app.request("/api/uptime", {}, env);
  assert.equal(uptimeRes.status, 200);
  const uptimeData = (await uptimeRes.json()) as any;
  assert.ok(Array.isArray(uptimeData.monitors));
});
