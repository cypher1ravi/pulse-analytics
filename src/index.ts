import type { ExecutionContext, MessageBatch, ScheduledController } from "@cloudflare/workers-types";
import { cleanup, createApp, type Env } from "./app.ts";
import { consumeEvents } from "./events.ts";
import { runChecks } from "./uptime/monitor.ts";

const app = createApp();

export async function handleScheduled(
  controller: { scheduledTime: number },
  env: Env,
  ctx?: { waitUntil(p: Promise<unknown>): void },
) {
  const now = new Date(controller.scheduledTime);
  const tasks: Promise<unknown>[] = [
    runChecks(env, undefined, now).then(({ results }) => {
      if (results.length > 0) {
        console.log(
          results.map((r) => `${r.up ? "UP" : "DOWN"} ${r.monitor} ${r.response_ms ?? "-"}ms`).join(" | "),
        );
      }
    }),
  ];

  // Daily at 03:00 UTC: analytics cleanup (events older than RETENTION_DAYS)
  if (now.getUTCHours() === 3 && now.getUTCMinutes() === 0) {
    tasks.push(
      cleanup(env, now).then((n) => console.log(`cleanup: deleted ${n} old analytics events`)),
    );
  }

  const all = Promise.all(tasks);
  if (ctx) ctx.waitUntil(all);
  return all;
}

export default {
  fetch: app.fetch,
  async scheduled(controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    await handleScheduled(controller, env, ctx);
  },
  // Consumer for the pulse-events queue: writes analytics events to D1 in batches.
  async queue(batch: MessageBatch<unknown>, env: Env) {
    await consumeEvents(batch, env);
  },
};
