CREATE EXTENSION IF NOT EXISTS timescaledb;

CREATE TABLE IF NOT EXISTS price_stock_timeseries (
    mpn text NOT NULL,
    supplier text NOT NULL,
    region text NOT NULL CHECK (region IN ('US', 'EU', 'CN', 'JP', 'VN')),
    price_original numeric NOT NULL CHECK (price_original >= 0),
    currency text NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
    price_usd numeric NOT NULL CHECK (price_usd >= 0),
    stock_qty integer CHECK (stock_qty >= 0),
    shops_in_stock integer CHECK (shops_in_stock >= 0),
    collected_at timestamptz NOT NULL,
    PRIMARY KEY (mpn, collected_at, supplier, region, currency)
);

SELECT create_hypertable('price_stock_timeseries', 'collected_at', if_not_exists => TRUE);
