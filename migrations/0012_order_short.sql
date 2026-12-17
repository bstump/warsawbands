-- A payment smaller than the tickets ordered (Bobbie, Dec 17, 2026): the buyer gets the tickets the money covers, and
-- the ones still owed are kept here (JSON like `items`: [{"t": type id, "q": count, "p": price in cents}]) so the
-- buyer can pay the rest and get them on the same order. NULL when nothing is owed.
ALTER TABLE ticket_orders ADD COLUMN short TEXT;
