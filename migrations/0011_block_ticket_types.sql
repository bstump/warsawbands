-- Paper tickets now get their type when the block is made (it's printed on the ticket). Tickets already in blocks
-- without a type become the event's Adult type (its first type if there's no "Adult"), at that type's price.
UPDATE tickets SET
  type_id = COALESCE(
    (SELECT y.id FROM ticket_types y WHERE y.event_id = tickets.event_id AND y.active = 1 AND lower(trim(y.name)) = 'adult' ORDER BY y.sort, y.id LIMIT 1),
    (SELECT y.id FROM ticket_types y WHERE y.event_id = tickets.event_id AND y.active = 1 ORDER BY y.sort, y.id LIMIT 1))
  WHERE block_id IS NOT NULL AND type_id IS NULL;
UPDATE tickets SET price = (SELECT y.price FROM ticket_types y WHERE y.id = tickets.type_id)
  WHERE block_id IS NOT NULL AND price IS NULL AND type_id IS NOT NULL;
