import { test } from "node:test";
import assert from "node:assert/strict";
import { buildApp } from "../src/app.ts";
import type { AnalyticsEvent, Sink } from "../src/sink.ts";

process.env.NODE_ENV = "test";

function memorySink() {
  const events: AnalyticsEvent[] = [];
  const sink: Sink = { send: async (e) => void events.push(e) };
  return { sink, events };
}

const CHROME = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

test("accepts a page view sent as text/plain (sendBeacon) and enriches it", async () => {
  const { sink, events } = memorySink();
  const app = await buildApp(sink);
  const res = await app.inject({
    method: "POST",
    url: "/collect",
    headers: { "content-type": "text/plain", "user-agent": CHROME },
    payload: JSON.stringify({ site: "www.example.com", path: "/blog?utm=x", referrer: "https://google.com/search", screen_w: 1440 }),
  });
  assert.equal(res.statusCode, 202);
  assert.equal(events.length, 1);
  const e = events[0];
  assert.equal(e.site, "example.com");
  assert.equal(e.path, "/blog");
  assert.equal(e.referrer, "google.com");
  assert.equal(e.device, "desktop");
  assert.equal(e.browser, "Chrome");
  assert.match(e.visitor_id, /^[0-9a-f]{16}$/);
  assert.ok(!Number.isNaN(Date.parse(e.ts)));
});

test("rejects invalid payloads", async () => {
  const { sink, events } = memorySink();
  const app = await buildApp(sink);
  const res = await app.inject({ method: "POST", url: "/collect", payload: { path: "/" } });
  assert.equal(res.statusCode, 400);
  assert.equal(events.length, 0);
});

test("ignores bots", async () => {
  const { sink, events } = memorySink();
  const app = await buildApp(sink);
  const res = await app.inject({
    method: "POST",
    url: "/collect",
    headers: { "user-agent": "Googlebot/2.1" },
    payload: { site: "example.com", path: "/" },
  });
  assert.equal(res.statusCode, 204);
  assert.equal(events.length, 0);
});
