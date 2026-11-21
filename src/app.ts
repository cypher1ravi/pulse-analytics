import Fastify from "fastify";
import cors from "@fastify/cors";
import rateLimit from "@fastify/rate-limit";
import { config } from "./config.ts";
import { cleanReferrer, dailyVisitorId, parseUserAgent } from "./enrich.ts";
import { createSink, type Sink } from "./sink.ts";

type CollectBody = {
  site: string;
  path: string;
  event?: string;
  referrer?: string;
  screen_w?: number;
};

const collectSchema = {
  body: {
    type: "object",
    required: ["site", "path"],
    additionalProperties: false,
    properties: {
      site: { type: "string", minLength: 1, maxLength: 253 },
      path: { type: "string", minLength: 1, maxLength: 1024 },
      event: { type: "string", minLength: 1, maxLength: 64, pattern: "^[a-zA-Z0-9_\\-]+$" },
      referrer: { type: "string", maxLength: 2048 },
      screen_w: { type: "integer", minimum: 0, maximum: 10000 },
    },
  },
} as const;

export async function buildApp(sink: Sink = createSink()) {
  // trustProxy: Cloud Run sits behind Google's load balancer, so the real client IP is in X-Forwarded-For.
  const app = Fastify({ logger: process.env.NODE_ENV !== "test", trustProxy: true, bodyLimit: 4 * 1024 });

  await app.register(cors, { origin: true, methods: ["POST"] });
  await app.register(rateLimit, { max: config.rateLimitPerMinute, timeWindow: "1 minute" });

  // navigator.sendBeacon sends text/plain to avoid a CORS preflight, so accept JSON in text/plain too.
  app.addContentTypeParser("text/plain", { parseAs: "string" }, (_req, body, done) => {
    try {
      done(null, JSON.parse(body as string));
    } catch {
      const err = new Error("Invalid JSON") as Error & { statusCode: number };
      err.statusCode = 400;
      done(err, undefined);
    }
  });

  app.get("/healthz", async () => ({ ok: true }));

  app.post<{ Body: CollectBody }>("/collect", { schema: collectSchema }, async (req, reply) => {
    const site = req.body.site.toLowerCase().replace(/^www\./, "");
    if (config.allowedSites.length && !config.allowedSites.includes(site)) {
      return reply.code(403).send({ error: "site not allowed" });
    }

    const ua = req.headers["user-agent"] ?? "";
    const { device, browser, isBot } = parseUserAgent(ua);
    if (isBot) return reply.code(204).send(); // ignore crawlers

    await sink.send({
      ts: new Date().toISOString(),
      site,
      path: req.body.path.split("?")[0].slice(0, 512), // drop query strings (may contain personal data)
      event: req.body.event ?? "pageview",
      referrer: cleanReferrer(req.body.referrer, site),
      device,
      browser,
      screen_w: req.body.screen_w ?? null,
      visitor_id: dailyVisitorId(config.visitorSalt, site, req.ip, ua),
    });

    return reply.code(202).send();
  });

  return app;
}
