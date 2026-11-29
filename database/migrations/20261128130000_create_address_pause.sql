-- migrate:up
CREATE TABLE address_pause (
  source_address text NOT NULL,
  reason text NOT NULL,
  paused_until bigint NOT NULL,
  updated_at bigint NOT NULL,
  CONSTRAINT address_pause_pk PRIMARY KEY (source_address)
);

-- migrate:down
DROP TABLE address_pause;
