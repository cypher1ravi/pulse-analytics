import type { D1Database, MessageBatch, Queue } from "@cloudflare/workers-types";

/**
 * One analytics event, fully enriched and anonymised by /collect before it is queued.
 * No IP address or user agent ever enters the queue: only the daily visitor hash.
 */
export type EventRow = {
  event_id: string; // UUID; makes writes idempotent (queues deliver at least once)
  ts: string;
  site: string;
  path: string;
  event: string;
  referrer: string | null;
  country: string | null;
  device: string | null;
  browser: string | null;
  screen_w: number | null;
  visitor_id: string;
};

type PipelineEnv = { DB: D1Database; EVENTS_QUEUE?: Queue<EventRow> };

const INSERT_EVENT =
  "INSERT OR IGNORE INTO events (event_id, ts, site, path, event, referrer, country, device, browser, screen_w, visitor_id) VALUES (?1, ?2, ?3, ?4, ?5, ?6, ?7, ?8, ?9, ?10, ?11)";

/** Writes events in ONE D1 batch (a single transaction). Duplicates by event_id are ignored. */
export async function insertEvents(db: D1Database, rows: EventRow[]) {
  if (rows.length === 0) return;
  const stmt = db.prepare(INSERT_EVENT);
  await db.batch(
    rows.map((r) =>
      stmt.bind(r.event_id, r.ts, r.site, r.path, r.event, r.referrer, r.country, r.device, r.browser, r.screen_w, r.visitor_id),
    ),
  );
}

/**
 * Producer side (called by /collect). Hands the event to the queue so the request returns at once;
 * the consumer writes events to D1 in batches. If the queue is not bound or the send fails
 * (e.g. the free daily queue quota is used up), the event is written directly, so nothing is lost.
 */
export async function recordEvent(env: PipelineEnv, row: EventRow): Promise<"queued" | "direct"> {
  if (env.EVENTS_QUEUE) {
    try {
      await env.EVENTS_QUEUE.send(row, { contentType: "json" });
      return "queued";
    } catch (err) {
      console.warn(`[events] queue send failed, writing directly: ${(err as Error).message}`);
    }
  }
  await insertEvents(env.DB, [row]);
  return "direct";
}

function isEventRow(v: unknown): v is EventRow {
  const r = v as Record<string, unknown> | null;
  return (
    !!r &&
    typeof r.event_id === "string" &&
    typeof r.ts === "string" &&
    typeof r.site === "string" &&
    typeof r.path === "string" &&
    typeof r.event === "string" &&
    typeof r.visitor_id === "string"
  );
}

/**
 * Consumer side (Worker `queue` handler). Cloudflare delivers up to `max_batch_size` messages
 * (or whatever arrived within `max_batch_timeout`). All valid events are written in one D1 batch.
 * On failure every message is retried with growing back-off; after `max_retries` Cloudflare moves
 * it to the dead-letter queue instead of dropping it.
 */
export async function consumeEvents(batch: MessageBatch<unknown>, env: PipelineEnv) {
  const valid = batch.messages.filter((m) => isEventRow(m.body));
  const invalid = batch.messages.length - valid.length;
  for (const m of batch.messages) if (!isEventRow(m.body)) m.ack(); // malformed: retrying can't fix it
  if (invalid) console.warn(`[events] dropped ${invalid} malformed message(s)`);
  if (valid.length === 0) return;

  try {
    await insertEvents(env.DB, valid.map((m) => m.body as EventRow));
    for (const m of valid) m.ack();
    console.log(`[events] wrote ${valid.length} event(s) in one batch`);
  } catch (err) {
    console.error(`[events] batch write failed, retrying ${valid.length}: ${(err as Error).message}`);
    for (const m of valid) m.retry({ delaySeconds: Math.min(300, 10 * 2 ** (m.attempts - 1)) });
  }
}
