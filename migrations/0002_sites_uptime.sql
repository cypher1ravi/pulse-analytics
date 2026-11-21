-- Sites tracked by Pulse (analytics key = domain).
CREATE TABLE IF NOT EXISTS sites (
  domain      TEXT PRIMARY KEY,          -- normalised hostname, e.g. ravindrachaubey.vercel.app
  name        TEXT NOT NULL,
  created_at  TEXT NOT NULL
);

-- What the uptime cron checks. A site gets one default monitor (https://<domain>/);
-- extra monitors (sitemap, API health) can exist, and site_domain may be NULL for uptime-only URLs.
CREATE TABLE IF NOT EXISTS monitors (
  id            INTEGER PRIMARY KEY AUTOINCREMENT,
  name          TEXT NOT NULL UNIQUE,    -- key used in history/state and alerts
  url           TEXT NOT NULL,
  expect_status INTEGER,                 -- NULL = any status < 400
  must_contain  TEXT,
  site_domain   TEXT REFERENCES sites(domain) ON DELETE CASCADE,
  enabled       INTEGER NOT NULL DEFAULT 1,
  created_at    TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS checks (
  ts          TEXT    NOT NULL,
  monitor     TEXT    NOT NULL,          -- monitors.name
  url         TEXT    NOT NULL,
  up          INTEGER NOT NULL,
  status_code INTEGER,
  response_ms INTEGER,
  error       TEXT
);
CREATE INDEX IF NOT EXISTS idx_checks_monitor_ts ON checks (monitor, ts);

CREATE TABLE IF NOT EXISTS monitor_state (
  monitor TEXT PRIMARY KEY,
  up      INTEGER NOT NULL,
  since   TEXT    NOT NULL
);

-- Seed data for sites and monitors
INSERT OR IGNORE INTO sites (domain, name, created_at) VALUES
  ('ravindrachaubey.vercel.app', 'Portfolio', strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('folify-gen.vercel.app', 'Folify', strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));

INSERT OR IGNORE INTO monitors (name, url, expect_status, must_contain, site_domain, enabled, created_at) VALUES
  ('Portfolio', 'https://ravindrachaubey.vercel.app/', NULL, NULL, 'ravindrachaubey.vercel.app', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Folify', 'https://folify-gen.vercel.app/', NULL, NULL, 'folify-gen.vercel.app', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Portfolio sitemap', 'https://ravindrachaubey.vercel.app/sitemap.xml', 200, NULL, 'ravindrachaubey.vercel.app', 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  ('Pulse API', 'https://pulse-analytics.ravindrachaubey.workers.dev/healthz', NULL, '"ok":true', NULL, 1, strftime('%Y-%m-%dT%H:%M:%fZ', 'now'));
