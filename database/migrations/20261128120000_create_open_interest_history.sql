-- migrate:up
CREATE TABLE open_interest_history (
  exchange text NOT NULL,
  symbol text NOT NULL,
  "interval" text NOT NULL,
  "time" bigint NOT NULL,
  "open" double precision,
  high double precision,
  low double precision,
  "close" double precision,
  open_usd double precision,
  high_usd double precision,
  low_usd double precision,
  close_usd double precision,
  CONSTRAINT open_interest_history_pk PRIMARY KEY (exchange, symbol, "interval", "time"),
  CONSTRAINT open_interest_history_coin_group_check CHECK (
    num_nonnulls("open", high, low, "close") = 0
    OR (
      num_nonnulls("open", high, low, "close") = 4
      AND "open" >= 0 AND "open" < 'Infinity'::double precision
      AND high >= 0 AND high < 'Infinity'::double precision
      AND low >= 0 AND low < 'Infinity'::double precision
      AND "close" >= 0 AND "close" < 'Infinity'::double precision
    )
  ),
  CONSTRAINT open_interest_history_usd_group_check CHECK (
    num_nonnulls(open_usd, high_usd, low_usd, close_usd) = 0
    OR (
      num_nonnulls(open_usd, high_usd, low_usd, close_usd) = 4
      AND open_usd >= 0 AND open_usd < 'Infinity'::double precision
      AND high_usd >= 0 AND high_usd < 'Infinity'::double precision
      AND low_usd >= 0 AND low_usd < 'Infinity'::double precision
      AND close_usd >= 0 AND close_usd < 'Infinity'::double precision
    )
  )
) PARTITION BY LIST ("interval");

CREATE TABLE open_interest_history_1m PARTITION OF open_interest_history
  FOR VALUES IN ('1m') WITH (fillfactor = 70);

-- migrate:down
DROP TABLE open_interest_history;
