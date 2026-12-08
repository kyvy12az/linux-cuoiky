BEGIN;

ALTER TABLE ai_worker_uptime ADD COLUMN IF NOT EXISTS session_started_at timestamptz;

CREATE TABLE IF NOT EXISTS ai_worker_sessions (
    worker text NOT NULL,
    started_at timestamptz NOT NULL,
    last_seen_at timestamptz NOT NULL,
    is_partial boolean NOT NULL DEFAULT false,
    PRIMARY KEY (worker, started_at)
);

WITH active AS (
    UPDATE ai_worker_uptime
    SET session_started_at = checked_at
    WHERE healthy AND session_started_at IS NULL
      AND checked_at >= now() - interval '30 seconds'
    RETURNING worker, session_started_at
)
INSERT INTO ai_worker_sessions (worker, started_at, last_seen_at, is_partial)
SELECT worker, session_started_at, session_started_at, true FROM active
ON CONFLICT DO NOTHING;

COMMIT;
