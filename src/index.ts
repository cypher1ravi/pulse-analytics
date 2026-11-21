import type { ExecutionContext, ScheduledController } from "@cloudflare/workers-types";
import { cleanup, createApp, type Env } from "./app.ts";

const app = createApp();

export default {
  fetch: app.fetch,
  async scheduled(_controller: ScheduledController, env: Env, ctx: ExecutionContext) {
    ctx.waitUntil(cleanup(env).then((n) => console.log(`cleanup: deleted ${n} old events`)));
  },
};
