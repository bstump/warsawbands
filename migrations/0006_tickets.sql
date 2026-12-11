-- Ticket sales for events: printed ticket blocks handed to students, online orders paid on GiveButter,
-- and check-in at the door. See src/lib/tickets.ts.

-- Ticket settings live on the event. They're live right away (not drafted), like event photos.
ALTER TABLE events ADD COLUMN tix_on INTEGER NOT NULL DEFAULT 0;          -- selling tickets for this event
ALTER TABLE events ADD COLUMN tix_price INTEGER NOT NULL DEFAULT 0;       -- cents
ALTER TABLE events ADD COLUMN tix_limit INTEGER;                          -- stop selling at this many (null = no limit)
ALTER TABLE events ADD COLUMN tix_online INTEGER NOT NULL DEFAULT 1;      -- show the Buy tickets box
ALTER TABLE events ADD COLUMN tix_close TEXT;                             -- online sales close, local 'YYYY-MM-DDTHH:MM'
ALTER TABLE events ADD COLUMN tix_name TEXT;                              -- line item in the Buy box, e.g. "All-you-can-eat dinner"
ALTER TABLE events ADD COLUMN tix_note TEXT;                              -- e.g. "kids under 5 free"
ALTER TABLE events ADD COLUMN gb_url TEXT;                                -- GiveButter campaign page buyers pay on
ALTER TABLE events ADD COLUMN gb_code TEXT;                               -- its campaign code (matches webhooks)

-- Students who sell tickets. They sign in to /sell with their 6-digit code; no account.
CREATE TABLE students (
  id INTEGER PRIMARY KEY,
  name TEXT NOT NULL,
  info TEXT NOT NULL DEFAULT '',                    -- "Clarinet · 11"
  code TEXT NOT NULL UNIQUE,                        -- 6 digits
  active INTEGER NOT NULL DEFAULT 1,                -- 0 = removed (kept for the records)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- A run of numbered tickets printed for one student.
CREATE TABLE ticket_blocks (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  letter TEXT NOT NULL,                             -- A, B, … per event
  student_id INTEGER REFERENCES students(id),
  first_no INTEGER NOT NULL,
  last_no INTEGER NOT NULL,
  printed_at TEXT,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX ticket_blocks_event ON ticket_blocks(event_id);

-- Online orders. Created as 'pending' when the buyer leaves for GiveButter; the GiveButter webhook marks them paid.
CREATE TABLE ticket_orders (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  token TEXT NOT NULL UNIQUE,                       -- the buyer's ticket page: /tickets/<token>
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  phone TEXT NOT NULL DEFAULT '',
  qty INTEGER NOT NULL,
  amount INTEGER NOT NULL,                          -- cents
  seller_id INTEGER REFERENCES students(id),
  status TEXT NOT NULL DEFAULT 'pending',           -- pending | paid | refunded
  gb_tid TEXT UNIQUE,                               -- GiveButter transaction id
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT
);
CREATE INDEX ticket_orders_event ON ticket_orders(event_id, status);

-- Every ticket, printed or online. `code` is on the ticket and in its QR code.
CREATE TABLE tickets (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  no INTEGER NOT NULL,
  code TEXT NOT NULL UNIQUE,
  block_id INTEGER REFERENCES ticket_blocks(id) ON DELETE CASCADE,
  order_id INTEGER REFERENCES ticket_orders(id) ON DELETE CASCADE,
  seller_id INTEGER REFERENCES students(id),
  buyer_name TEXT NOT NULL DEFAULT '',
  buyer_contact TEXT NOT NULL DEFAULT '',
  paid_by TEXT,                                     -- cash | check | card
  sold_at TEXT,                                     -- null = still with the student
  issued_at TEXT NOT NULL DEFAULT (datetime('now')),-- printed on the ticket
  checked_in_at TEXT,
  void INTEGER NOT NULL DEFAULT 0,
  UNIQUE (event_id, no)
);
CREATE INDEX tickets_event ON tickets(event_id);
CREATE INDEX tickets_block ON tickets(block_id);
CREATE INDEX tickets_order ON tickets(order_id);
