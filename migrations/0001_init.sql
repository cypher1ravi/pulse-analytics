-- One row per page view or custom event. No IP addresses or cookies are stored.
CREATE TABLE IF NOT EXISTS events (
  ts         TEXT    NOT NULL,          -- ISO 8601 UTC, e.g. 2026-11-21T10:15:30.123Z
  site       TEXT    NOT NULL,
  path       TEXT    NOT NULL,
  event      TEXT    NOT NULL DEFAULT 'pageview',
  referrer   TEXT,                       -- hostname only
  country    TEXT,                       -- 2-letter code from Cloudflare
  device     TEXT,
  browser    TEXT,
  screen_w   INTEGER,
  visitor_id TEXT    NOT NULL            -- daily-rotating anonymous hash
);

-- Every dashboard query filters by site and time range, so this index keeps reads small.
CREATE INDEX IF NOT EXISTS idx_events_site_ts ON events (site, ts);
