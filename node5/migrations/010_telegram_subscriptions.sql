BEGIN;

ALTER TABLE stock_alerts
    ADD COLUMN IF NOT EXISTS shops_in_stock integer CHECK (shops_in_stock >= 0);

CREATE TABLE IF NOT EXISTS telegram_subscriptions (
    chat_id text NOT NULL,
    mpn text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (chat_id, mpn)
);

CREATE INDEX IF NOT EXISTS telegram_subscriptions_mpn
    ON telegram_subscriptions (mpn, chat_id);

CREATE TABLE IF NOT EXISTS telegram_deliveries (
    mpn text NOT NULL,
    supplier text NOT NULL,
    region text NOT NULL,
    currency text NOT NULL,
    collected_at timestamptz NOT NULL,
    kind text NOT NULL,
    chat_id text NOT NULL,
    sent_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (mpn, supplier, region, currency, collected_at, kind, chat_id)
);

CREATE TABLE IF NOT EXISTS telegram_bot_state (
    id boolean PRIMARY KEY DEFAULT true CHECK (id),
    last_update_id bigint
);

COMMIT;
