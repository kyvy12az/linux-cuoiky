CREATE TABLE IF NOT EXISTS forecast_runs (
    id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
    mpn text NOT NULL,
    region text NOT NULL,
    horizon_days integer NOT NULL CHECK (horizon_days IN (7, 14, 30)),
    issued_at timestamptz NOT NULL,
    worker text NOT NULL,
    points jsonb NOT NULL
);

CREATE INDEX IF NOT EXISTS forecast_runs_lookup
    ON forecast_runs (mpn, region, horizon_days, issued_at DESC, id DESC);
