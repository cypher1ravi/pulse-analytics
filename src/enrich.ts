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
  const isBot = !s || /bot|crawler|spider|crawling|headless|lighthouse|curl\/|wget|python-requests/.test(s);
  return { device, browser, isBot };
}

/**
 * Cookie-free visitor id: SHA-256 of (salt, date, site, ip, user agent), cut to 16 hex chars.
 * It changes every day and can't be reversed, so no personal data is stored.
 */
export async function dailyVisitorId(salt: string, site: string, ip: string, ua: string, now = new Date()) {
  const day = now.toISOString().slice(0, 10);
  const data = new TextEncoder().encode(`${salt}|${day}|${site}|${ip}|${ua}`);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", data));
  return Array.from(hash.slice(0, 8), (b) => b.toString(16).padStart(2, "0")).join("");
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

export const normaliseSite = (site: string) => site.trim().toLowerCase().replace(/^www\./, "");
