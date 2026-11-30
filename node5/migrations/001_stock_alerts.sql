CREATE TABLE IF NOT EXISTS stock_alerts (
    mpn text NOT NULL,
    supplier text NOT NULL,
    region text NOT NULL,
    currency text NOT NULL,
    collected_at timestamptz NOT NULL,
    stock_qty integer NOT NULL CHECK (stock_qty >= 0),
    detected_at timestamptz NOT NULL DEFAULT now(),
    PRIMARY KEY (mpn, supplier, region, currency, collected_at)
);
