-- The phone strip at the top of the home page (Bobbie, Dec 17, 2026; mockup "Proposal — slim featured strip", option 1):
-- turned on per event under "Selling online" in the event's Tickets section. Off by default.
ALTER TABLE events ADD COLUMN tix_banner INTEGER NOT NULL DEFAULT 0;
