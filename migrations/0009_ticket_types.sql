-- Ticket types (Adult, Child, …) per event, each with its own price. Paper tickets have no type until they're sold:
-- the student picks the kind when recording the sale. Online tickets get theirs from the order.
CREATE TABLE ticket_types (
  id INTEGER PRIMARY KEY,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  name TEXT NOT NULL,                               -- "Adult"
  note TEXT NOT NULL DEFAULT '',                    -- "Ages 5–12", shown under the name
  price INTEGER NOT NULL DEFAULT 0,                 -- cents
  sort INTEGER NOT NULL DEFAULT 0,
  active INTEGER NOT NULL DEFAULT 1                 -- 0 = removed, kept because tickets use it
);
CREATE INDEX ticket_types_event ON ticket_types(event_id, sort);

ALTER TABLE tickets ADD COLUMN type_id INTEGER REFERENCES ticket_types(id);  -- set when sold
ALTER TABLE tickets ADD COLUMN price INTEGER;                                -- cents, what it sold for
ALTER TABLE ticket_orders ADD COLUMN items TEXT NOT NULL DEFAULT '[]';       -- [{"t": type id, "q": qty, "p": cents each}]

-- Events that already sell tickets get one type from their old single price (tix_price / tix_name stay, unused).
INSERT INTO ticket_types (event_id, name, price)
  SELECT e.id, COALESCE(NULLIF(trim(e.tix_name), ''), 'General admission'), e.tix_price FROM events e
  WHERE e.tix_on = 1 OR e.tix_price > 0 OR EXISTS (SELECT 1 FROM tickets t WHERE t.event_id = e.id) OR EXISTS (SELECT 1 FROM ticket_orders o WHERE o.event_id = e.id);
UPDATE tickets SET
  type_id = (SELECT y.id FROM ticket_types y WHERE y.event_id = tickets.event_id),
  price = COALESCE((SELECT o.amount / o.qty FROM ticket_orders o WHERE o.id = tickets.order_id AND o.qty > 0), (SELECT y.price FROM ticket_types y WHERE y.event_id = tickets.event_id))
  WHERE sold_at IS NOT NULL OR order_id IS NOT NULL;
UPDATE ticket_orders SET items = json_array(json_object(
  't', (SELECT y.id FROM ticket_types y WHERE y.event_id = ticket_orders.event_id),
  'q', qty, 'p', CASE WHEN qty > 0 THEN amount / qty ELSE 0 END));
