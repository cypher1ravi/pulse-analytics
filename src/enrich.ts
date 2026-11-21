import { createHash } from "node:crypto";

/** Very small user-agent classifier. Good enough for dashboards; no third-party library needed. */
export function parseUserAgent(ua: string) {
  const s = ua.toLowerCase();
  const device = /ipad|tablet/.test(s) ? "tablet" : /mobi|android|iphone/.test(s) ? "mobile" : "desktop";
  const browser = /edg\//.test(s)
    ? "Edge"
    : /opr\/|opera/.test(s)
      ? "Opera"
      : /firefox\//.test(s)
        ? "Firefox"
        : /chrome\//.test(s)
          ? "Chrome"
          : /safari\//.test(s)
            ? "Safari"
            : "Other";
  const isBot = /bot|crawler|spider|crawling|headless|lighthouse/.test(s);
  return { device, browser, isBot };
}

/**
 * Cookie-free visitor id: a hash of (salt, date, site, ip, user agent).
 * It changes every day and can't be reversed, so no personal data is stored.
 */
export function dailyVisitorId(salt: string, site: string, ip: string, ua: string, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  return createHash("sha256").update(`${salt}|${day}|${site}|${ip}|${ua}`).digest("hex").slice(0, 16);
}

/** Keep only the referrer's hostname, and drop self-referrals. */
export function cleanReferrer(referrer: string | undefined, site: string) {
  if (!referrer) return null;
  try {
    const host = new URL(referrer).hostname.replace(/^www\./, "");
    return host && host !== site ? host : null;
  } catch {
    return null;
  }
}
