CREATE TABLE orders (
  id text PRIMARY KEY,
  customer text NOT NULL,
  total_minor bigint NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);
