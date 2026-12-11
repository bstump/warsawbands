-- GiveButter refunds: each refund is recorded once (GiveButter may send the same webhook again), partial refunds void only
-- as many tickets as they cover, and every GiveButter id that can point at an order (the payment and its sub-transactions)
-- is kept so a refund finds its order whichever id it names.
ALTER TABLE ticket_orders ADD COLUMN refunded INTEGER NOT NULL DEFAULT 0;  -- cents refunded so far

CREATE TABLE ticket_refunds (
  gb_id TEXT PRIMARY KEY,                -- GiveButter refund id
  order_id INTEGER NOT NULL REFERENCES ticket_orders(id) ON DELETE CASCADE,
  amount INTEGER NOT NULL,               -- cents
  voided INTEGER NOT NULL DEFAULT 0,     -- tickets this refund voided
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE ticket_gb_ids (
  gb_id TEXT PRIMARY KEY,
  order_id INTEGER NOT NULL REFERENCES ticket_orders(id) ON DELETE CASCADE
);
INSERT OR IGNORE INTO ticket_gb_ids (gb_id, order_id) SELECT gb_tid, id FROM ticket_orders WHERE gb_tid IS NOT NULL;
