import { test } from "node:test";
import assert from "node:assert/strict";
import { cleanup, createApp, type Env } from "../src/app.ts";
import { createTestD1 } from "./d1.ts";

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";
const IPHONE = "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Version/18.0 Mobile/15E148 Safari/604.1";

function setup(vars: Partial<Env> = {}) {
  const db = createTestD1();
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
  const { db, collect } = setup({ ALLOWED_SITES: "example.com" });
  assert.equal((await collect("not json")).status, 400);
  assert.equal((await collect({ path: "/" })).status, 400);
  assert.equal((await collect({ site: "example.com", path: "no-slash" })).status, 400);
  assert.equal((await collect({ site: "evil.com", path: "/" })).status, 403);
  assert.equal((await collect({ site: "example.com", path: "/" }, "Googlebot/2.1")).status, 204);
  assert.equal((db.sqlite.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n, 0);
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
