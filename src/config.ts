// All settings come from environment variables (see .env.example).

const list = (v: string | undefined) =>
  (v ?? "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);

export const config = {
  port: Number(process.env.PORT ?? 8080),

  /** "log" prints events (local dev, no Google account needed). "pubsub" publishes to Pub/Sub. */
  sink: (process.env.SINK ?? "log") as "log" | "pubsub",
  pubsubTopic: process.env.PUBSUB_TOPIC ?? "pageviews",

  /** Sites allowed to send events, e.g. "ravindrachaubey.vercel.app,folify-gen.vercel.app". Empty = allow any (dev only). */
  allowedSites: list(process.env.ALLOWED_SITES),

  /** Secret mixed into the daily visitor hash. Set a long random value in production. */
  visitorSalt: process.env.VISITOR_SALT ?? "dev-only-salt",

  /** Max events per IP per minute. */
  rateLimitPerMinute: Number(process.env.RATE_LIMIT_PER_MINUTE ?? 120),
};
