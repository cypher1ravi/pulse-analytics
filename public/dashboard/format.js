/** Formatting helpers for the Pulse Analytics dashboard.
 *  Pure functions – no DOM access, no side effects.
 */

const numFmt = new Intl.NumberFormat();
const regionNames = new Intl.DisplayNames(["en"], { type: "region" });

/** Format a number with locale grouping. */
export function fmtNum(n) {
  return numFmt.format(n);
}

/** Format n/total as a rounded percentage string. */
export function fmtPct(n, total) {
  if (total === 0) return "0%";
  return `${Math.round((n / total) * 100)}%`;
}

/** Short date: "22 Oct", "4 Nov". */
export function fmtDate(isoStr) {
  const d = new Date(isoStr);
  const day = d.getUTCDate();
  const mon = d.toLocaleString("en", { month: "short", timeZone: "UTC" });
  return `${day} ${mon}`;
}

/** Full date with weekday: "Tue 4 Nov". */
export function fmtDateFull(isoStr) {
  const d = new Date(isoStr);
  const wd = d.toLocaleString("en", { weekday: "short", timeZone: "UTC" });
  const day = d.getUTCDate();
  const mon = d.toLocaleString("en", { month: "short", timeZone: "UTC" });
  return `${wd} ${day} ${mon}`;
}

/** Format an hour number (0–23) as "HH:00". */
export function fmtHour(h) {
  return `${String(h).padStart(2, "0")}:00`;
}

/** Format an hour range: "21:00–22:00", wrapping at midnight. */
export function fmtHourRange(h) {
  return `${fmtHour(h)}\u2013${fmtHour((h + 1) % 24)}`;
}

/** Country name from a 2-letter ISO code via Intl.DisplayNames. */
export function countryName(code) {
  try {
    return regionNames.of(code) ?? code;
  } catch {
    return code;
  }
}

/** Flag emoji from a 2-letter ISO code. */
export function countryFlag(code) {
  const offset = 0x1F1E6 - 0x41; // regional-indicator A minus ASCII A
  return String.fromCodePoint(
    code.charCodeAt(0) + offset,
    code.charCodeAt(1) + offset,
  );
}

/** Escape text for safe use inside innerHTML. */
export function esc(s) {
  return String(s).replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]);
}

/** Round up to a "nice" Y-axis maximum. */
export function niceMax(n) {
  if (n <= 0) return 10;
  const steps = [10, 20, 50, 100, 200, 500, 1000, 2000, 5000, 10000, 20000, 50000, 100000];
  for (const s of steps) {
    if (n <= s) return s;
  }
  // For very large values, round up to the nearest power-of-10 multiple
  const mag = Math.pow(10, Math.floor(Math.log10(n)));
  return Math.ceil(n / mag) * mag;
}
