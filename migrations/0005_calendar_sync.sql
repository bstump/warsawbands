-- Events synced from the band's ParentSquare calendar (src/lib/calendar-sync.ts).
-- source_uid: the feed's UID; NULL for events made on the site.
-- sync_state: 'pending' (waiting for an admin to approve), 'approved', 'dismissed' (never show again),
--             'removed' (was approved, then disappeared from the feed; hidden for review).
-- sync_kind:  the event type it was sorted into (concert, contest, game, …).
-- feed_*:     the feed's last values. When a field still equals its feed_* value, nobody edited it on
--             the site, so the next sync may update it; otherwise the site's edit wins.
ALTER TABLE events ADD COLUMN source_uid TEXT;
ALTER TABLE events ADD COLUMN sync_state TEXT;
ALTER TABLE events ADD COLUMN sync_kind TEXT;
ALTER TABLE events ADD COLUMN feed_title TEXT;
ALTER TABLE events ADD COLUMN feed_date TEXT;
ALTER TABLE events ADD COLUMN feed_time TEXT;
CREATE UNIQUE INDEX events_source ON events(source_uid);
