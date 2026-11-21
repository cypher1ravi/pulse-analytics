-- Uptime rollups: the status page and dashboard read ~200 rows instead of scanning
-- 30 days of raw per-minute checks (D1 free tier: 5M rows read/day).
-- From now on `checks` keeps failed checks only (the incident log).
-- ms_sum / ms_n cover successful checks only (average response time of a working site).

CREATE TABLE IF NOT EXISTS checks_hourly (
  hour    TEXT    NOT NULL,              -- "2026-11-22T14" (UTC)
  monitor TEXT    NOT NULL,
  up      INTEGER NOT NULL DEFAULT 0,
  n       INTEGER NOT NULL DEFAULT 0,
  ms_sum  INTEGER NOT NULL DEFAULT 0,
  ms_n    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (hour, monitor)
) WITHOUT ROWID;

CREATE TABLE IF NOT EXISTS checks_daily (
  day     TEXT    NOT NULL,              -- "2026-11-22" (UTC)
  monitor TEXT    NOT NULL,
  up      INTEGER NOT NULL DEFAULT 0,
  n       INTEGER NOT NULL DEFAULT 0,
  ms_sum  INTEGER NOT NULL DEFAULT 0,
  ms_n    INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (day, monitor)
) WITHOUT ROWID;

-- Small key/value table, e.g. last_run = time of the latest cron run.
CREATE TABLE IF NOT EXISTS uptime_meta (
  key   TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Carry over history already stored as raw rows, then keep only the failures.
INSERT OR IGNORE INTO checks_hourly (hour, monitor, up, n, ms_sum, ms_n)
  SELECT substr(ts, 1, 13), monitor, SUM(up), COUNT(*),
         COALESCE(SUM(CASE WHEN up = 1 THEN response_ms END), 0),
         SUM(CASE WHEN up = 1 AND response_ms IS NOT NULL THEN 1 ELSE 0 END)
  FROM checks GROUP BY 1, 2;

INSERT OR IGNORE INTO checks_daily (day, monitor, up, n, ms_sum, ms_n)
  SELECT substr(ts, 1, 10), monitor, SUM(up), COUNT(*),
         COALESCE(SUM(CASE WHEN up = 1 THEN response_ms END), 0),
         SUM(CASE WHEN up = 1 AND response_ms IS NOT NULL THEN 1 ELSE 0 END)
  FROM checks GROUP BY 1, 2;

DELETE FROM checks WHERE up = 1;
