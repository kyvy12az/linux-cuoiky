BEGIN;
CREATE EXTENSION IF NOT EXISTS unaccent;
CREATE TABLE IF NOT EXISTS component_metadata (
    mpn text PRIMARY KEY,
    name text,
    category text,
    image_url text
);
INSERT INTO component_metadata (mpn, name, category) VALUES
    ('LM2596S-ADJ', 'IC hạ áp điều chỉnh LM2596', 'IC nguồn'),
    ('NE555P', 'IC định thời NE555', 'IC định thời'),
    ('STM32F103C8T6', 'Vi điều khiển STM32F103', 'Vi điều khiển')
ON CONFLICT DO NOTHING;

ALTER TABLE forecast_runs ADD COLUMN IF NOT EXISTS analysis jsonb;
ALTER TABLE stock_alerts
    ADD COLUMN IF NOT EXISTS kind text NOT NULL DEFAULT 'low_stock',
    ADD COLUMN IF NOT EXISTS detail text;
ALTER TABLE stock_alerts DROP CONSTRAINT stock_alerts_pkey;
ALTER TABLE stock_alerts ADD PRIMARY KEY (mpn, supplier, region, currency, collected_at, kind);
COMMIT;
