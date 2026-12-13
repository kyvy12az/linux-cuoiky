BEGIN;

CREATE TABLE IF NOT EXISTS telegram_browser_links (
    token_hash text PRIMARY KEY CHECK (token_hash ~ '^[a-f0-9]{64}$'),
    browser_token_hash text NOT NULL UNIQUE CHECK (browser_token_hash ~ '^[a-f0-9]{64}$'),
    chat_id text,
    created_at timestamptz NOT NULL DEFAULT now(),
    expires_at timestamptz,
    linked_at timestamptz,
    CHECK ((chat_id IS NULL AND linked_at IS NULL) OR (chat_id IS NOT NULL AND linked_at IS NOT NULL))
);

CREATE INDEX IF NOT EXISTS telegram_browser_links_expiry
    ON telegram_browser_links (expires_at) WHERE chat_id IS NULL;

COMMIT;
