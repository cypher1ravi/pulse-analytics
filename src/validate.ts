export type CollectInput = {
  site: string;
  path: string;
  event: string;
  referrer?: string;
  screen_w: number | null;
};

const isStr = (v: unknown, max: number): v is string => typeof v === "string" && v.length > 0 && v.length <= max;

/** Hand-written validation keeps the Worker tiny (no schema library). Returns null if invalid. */
export function parseCollect(body: unknown): CollectInput | null {
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const b = body as Record<string, unknown>;

  if (!isStr(b.site, 253) || !isStr(b.path, 1024) || !b.path.startsWith("/")) return null;
  if (b.event !== undefined && !(isStr(b.event, 64) && /^[a-zA-Z0-9_-]+$/.test(b.event))) return null;
  if (b.referrer !== undefined && !(typeof b.referrer === "string" && b.referrer.length <= 2048)) return null;
  if (b.screen_w !== undefined && !(Number.isInteger(b.screen_w) && (b.screen_w as number) >= 0 && (b.screen_w as number) <= 10000)) {
    return null;
  }

  return {
    site: b.site,
    path: b.path,
    event: (b.event as string | undefined) ?? "pageview",
    referrer: b.referrer as string | undefined,
    screen_w: (b.screen_w as number | undefined) ?? null,
  };
}
