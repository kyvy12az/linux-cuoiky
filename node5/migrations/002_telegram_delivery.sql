BEGIN;

ALTER TABLE stock_alerts
    ADD COLUMN IF NOT EXISTS telegram_pending boolean NOT NULL DEFAULT false,
    ADD COLUMN IF NOT EXISTS telegram_sent_at timestamptz;

ALTER TABLE stock_alerts ALTER COLUMN telegram_pending SET DEFAULT true;

CREATE INDEX IF NOT EXISTS stock_alerts_telegram_queue
    ON stock_alerts (detected_at) WHERE telegram_pending;

COMMIT;
