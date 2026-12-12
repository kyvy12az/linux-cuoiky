BEGIN;

DELETE FROM stock_alerts
WHERE mpn = 'LM2596S-ADJ' AND supplier IN ('Demo US', 'Demo VN');

DELETE FROM price_stock_timeseries
WHERE mpn = 'LM2596S-ADJ' AND supplier IN ('Demo US', 'Demo VN');

COMMIT;
