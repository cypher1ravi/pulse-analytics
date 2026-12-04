-- Queues deliver at least once: a batch can be redelivered if its acknowledgement is lost.
-- Each event carries a UUID from /collect, and INSERT OR IGNORE on this unique index
-- makes the write idempotent. Older rows have NULL (SQLite allows many NULLs in a UNIQUE index).
ALTER TABLE events ADD COLUMN event_id TEXT;
CREATE UNIQUE INDEX IF NOT EXISTS idx_events_event_id ON events (event_id);
