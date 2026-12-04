import { test } from "node:test";
import assert from "node:assert/strict";
import { clearSitesCache, createApp, type Env } from "../src/app.ts";
import { consumeEvents, type EventRow } from "../src/events.ts";
import { createTestD1 } from "./d1.ts";

const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

function setup(queue?: { send(body: EventRow): Promise<void> }) {
  clearSitesCache();
  const db = createTestD1();
  const env = { DB: db as unknown as Env["DB"], VISITOR_SALT: "test", EVENTS_QUEUE: queue } as unknown as Env;
  const app = createApp();
  const collect = (path: string) =>
    app.request(
      "/collect",
      { method: "POST", body: JSON.stringify({ site: "ravindrachaubey.vercel.app", path }), headers: { "user-agent": UA, "cf-connecting-ip": "9.8.7.6" } },
      env,
    );
  const count = () => (db.sqlite.prepare("SELECT COUNT(*) AS n FROM events").get() as { n: number }).n;
  return { db, env, collect, count };
}

/** Minimal stand-in for Cloudflare's MessageBatch, recording ack/retry calls. */
function fakeBatch(bodies: unknown[], attempts = 1) {
  const acked: number[] = [];
  const retried: { i: number; delaySeconds?: number }[] = [];
  const messages = bodies.map((body, i) => ({
    id: `m${i}`,
    timestamp: new Date(),
    body,
    attempts,
    ack: () => acked.push(i),
    retry: (o?: { delaySeconds?: number }) => retried.push({ i, delaySeconds: o?.delaySeconds }),
  }));
  return { batch: { queue: "pulse-events", messages, ackAll() {}, retryAll() {} } as never, acked, retried };
}

test("with a queue bound, /collect enqueues an anonymised event instead of writing", async () => {
  const sent: EventRow[] = [];
  const { collect, count } = setup({ send: async (b) => void sent.push(b) });

  assert.equal((await collect("/projects?ref=x")).status, 202);
  assert.equal(count(), 0, "nothing is written synchronously");
  assert.equal(sent.length, 1);
  assert.equal(sent[0].path, "/projects");
  assert.match(sent[0].event_id, /^[0-9a-f-]{36}$/);
  const raw = JSON.stringify(sent[0]);
  assert.ok(!raw.includes("9.8.7.6") && !raw.includes("Mozilla"), "no IP or user agent in the queue");
});

test("if the queue send fails, /collect falls back to a direct write", async () => {
  const { collect, count } = setup({ send: async () => Promise.reject(new Error("quota exceeded")) });
  assert.equal((await collect("/")).status, 202);
  assert.equal(count(), 1);
});

test("consumer writes a batch in one go, drops malformed messages, and ignores redelivered events", async () => {
  const sent: EventRow[] = [];
  const { env, collect, count } = setup({ send: async (b) => void sent.push(b) });
  for (const p of ["/", "/about", "/projects"]) await collect(p);

  const first = fakeBatch([...sent, { nonsense: true }]);
  await consumeEvents(first.batch, env);
  assert.equal(count(), 3);
  assert.deepEqual(first.acked.sort(), [0, 1, 2, 3], "valid ones acked after the write, malformed acked to drop it");
  assert.equal(first.retried.length, 0);

  // At-least-once delivery: the same batch arrives again. event_id makes it a no-op.
  await consumeEvents(fakeBatch(sent).batch, env);
  assert.equal(count(), 3, "no duplicates");
});

test("consumer retries the whole batch with back-off when D1 fails", async () => {
  const sent: EventRow[] = [];
  const { env, collect, count } = setup({ send: async (b) => void sent.push(b) });
  await collect("/");
  await collect("/x");

  const brokenEnv = { ...env, DB: { prepare: env.DB.prepare.bind(env.DB), batch: async () => Promise.reject(new Error("D1 down")) } } as unknown as Env;
  const run = fakeBatch(sent, 3);
  await consumeEvents(run.batch, brokenEnv);
  assert.equal(count(), 0);
  assert.equal(run.acked.length, 0, "nothing acked on failure");
  assert.deepEqual(run.retried.map((r) => r.delaySeconds), [40, 40], "3rd attempt waits 40 s");
});
