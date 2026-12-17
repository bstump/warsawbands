-- A ticket type can be sold online and on paper (1, the default) or on paper only (0), e.g. Adult online, Child on paper.
-- Free types are always paper only, whatever this says (GiveButter needs an amount).
ALTER TABLE ticket_types ADD COLUMN online INTEGER NOT NULL DEFAULT 1;
