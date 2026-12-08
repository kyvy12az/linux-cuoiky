CREATE TABLE IF NOT EXISTS ai_worker_uptime (
    worker text PRIMARY KEY,
    healthy boolean NOT NULL,
    checked_at timestamptz NOT NULL,
    last_seen_at timestamptz,
    session_seconds double precision NOT NULL DEFAULT 0,
    total_seconds double precision NOT NULL DEFAULT 0
);
