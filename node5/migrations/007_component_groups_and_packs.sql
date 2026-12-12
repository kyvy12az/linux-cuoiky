BEGIN;
ALTER TABLE price_stock_timeseries ADD COLUMN IF NOT EXISTS pack_qty integer NOT NULL DEFAULT 1 CHECK (pack_qty > 0);
ALTER TABLE price_stock_timeseries ALTER COLUMN stock_qty DROP NOT NULL;
ALTER TABLE price_stock_timeseries ADD COLUMN IF NOT EXISTS shops_in_stock integer CHECK (shops_in_stock >= 0);
ALTER TABLE stock_alerts ALTER COLUMN stock_qty DROP NOT NULL;

-- Giá đầu vào là giá của quy cách bán. Tồn kho đầu vào luôn tính theo đơn vị lẻ.
CREATE OR REPLACE VIEW market_unit_observations AS
SELECT mpn, supplier, region, price_original / pack_qty AS price_original, currency,
       price_usd / pack_qty AS price_usd, stock_qty, shops_in_stock, collected_at, pack_qty
FROM price_stock_timeseries;

CREATE OR REPLACE FUNCTION market_component_group(label text) RETURNS text
LANGUAGE sql STABLE AS $$
    SELECT CASE
        WHEN key ~ '^(pc|phan cung pc)$|cpu|ssd|hdd|mainboard|gpu|vga|(^| )ram( |$)' THEN 'pc'
        WHEN key ~ '^passive$|thu dong|dien tro|tu dien|cuon cam|thach anh|resistor|capacitor|inductor|crystal' THEN 'passive'
        WHEN key ~ '^sensor(s)?$|cam bien|module|oled|lo ra|lora|gps|wi-fi' THEN 'sensors_modules'
        WHEN key ~ '^(electromechanical|connectors?)$|co dien|ket noi|ro-le|ro le|relay|cong tac|cau chi|dau noi|usb-c|header' THEN 'electromechanical_connectors'
        WHEN key ~ '^optoelectronics$|quang dien|photodiode|led|opto' THEN 'optoelectronics'
        WHEN key ~ '^discrete$|ban dan roi|mosfet|transistor|diode' THEN 'discrete'
        WHEN key ~ '^ic(s)?$|^ic |vi mach|vi dieu khien|op-amp|mcu' THEN 'ics'
    END
    FROM (SELECT lower(unaccent(trim(coalesce(label, '')))) AS key) normalized
$$;

CREATE OR REPLACE FUNCTION market_low_stock_limit(component_group text) RETURNS integer
LANGUAGE sql IMMUTABLE AS $$
    SELECT CASE component_group WHEN 'pc' THEN 2 WHEN 'passive' THEN 99 ELSE 10 END
$$;

ALTER TABLE component_metadata ADD COLUMN IF NOT EXISTS component_group text
    CHECK (component_group IN ('ics', 'discrete', 'passive', 'sensors_modules',
                               'optoelectronics', 'electromechanical_connectors', 'pc'));
UPDATE component_metadata
SET component_group = market_component_group(category)
WHERE component_group IS NULL;
COMMIT;
