BEGIN;

-- Pricify reports the number of stores, not per-unit inventory.
ALTER TABLE price_stock_timeseries ALTER COLUMN stock_qty DROP NOT NULL;
ALTER TABLE price_stock_timeseries
    ADD COLUMN IF NOT EXISTS shops_in_stock integer CHECK (shops_in_stock >= 0);

ALTER TABLE stock_alerts ALTER COLUMN stock_qty DROP NOT NULL;
ALTER TABLE stock_alerts
    ADD COLUMN IF NOT EXISTS shops_in_stock integer CHECK (shops_in_stock >= 0);

CREATE OR REPLACE VIEW market_unit_observations AS
SELECT mpn, supplier, region, price_original / pack_qty AS price_original, currency,
       price_usd / pack_qty AS price_usd, stock_qty, shops_in_stock, collected_at, pack_qty
FROM price_stock_timeseries;

COMMIT;
