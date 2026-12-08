-- On-page editing: roles, invites, drafts, and flexible sections on lineup (About) pages.

-- Admins manage users and settings; editors change content. Existing accounts stay admins.
ALTER TABLE users ADD COLUMN role TEXT NOT NULL DEFAULT 'admin' CHECK (role IN ('admin', 'editor'));

-- Email invites. The token is only stored hashed.
CREATE TABLE invites (
  token_hash TEXT PRIMARY KEY,
  email TEXT NOT NULL COLLATE NOCASE,
  role TEXT NOT NULL DEFAULT 'editor' CHECK (role IN ('admin', 'editor')),
  invited_by INTEGER REFERENCES users(id) ON DELETE SET NULL,
  expires_at INTEGER NOT NULL,             -- unix seconds
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

-- Unpublished edits. One row per changed field; Publish copies them into the real tables.
-- entity: page | event | sponsor | tier | section | setting
-- field "_publish" = a new item waiting to go live.
CREATE TABLE drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  entity TEXT NOT NULL,
  entity_id INTEGER NOT NULL,
  field TEXT NOT NULL,
  value TEXT NOT NULL,
  user_id INTEGER REFERENCES users(id) ON DELETE SET NULL,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (entity, entity_id, field)
);

-- Extra blocks editors add to a lineup page: text, photos, video, or a button.
CREATE TABLE page_sections (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  page_id INTEGER NOT NULL REFERENCES pages(id) ON DELETE CASCADE,
  type TEXT NOT NULL CHECK (type IN ('text', 'gallery', 'video', 'button')),
  data TEXT NOT NULL DEFAULT '{}',         -- JSON: heading, body, images[], video, label, href
  sort INTEGER NOT NULL DEFAULT 0,
  published INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX page_sections_page ON page_sections(page_id, sort);

-- Sponsors and tiers can be added as drafts too.
ALTER TABLE sponsors ADD COLUMN published INTEGER NOT NULL DEFAULT 1;
ALTER TABLE sponsor_tiers ADD COLUMN published INTEGER NOT NULL DEFAULT 1;

-- New home page headline and the redesign's short lines.
UPDATE settings SET value = json_set(value,
  '$.headline', 'Make some noise, Warsaw.',
  '$.lineup_intro', 'Six ensembles. One orange-and-black family. Pick your section.',
  '$.join_title', 'Join the band.'
) WHERE key = 'home';

-- Volunteers overview: the old site's guidance, as editable text.
UPDATE pages SET body = '<h2>Before you start</h2>
<h3>Background check</h3><p>All volunteers 18 and over are expected to have a background check on file. To get started, contact Lori Owens through the <a href="/contact?to=band-boosters">contact form</a> and choose Band Boosters.</p>
<h3>Watch for the signup</h3><p>A volunteer signup request goes out before each band event. It covers the positions usually needed for football games and marching band competitions.</p>
<h3>Wristbands are limited</h3><p>A limited number of wristbands are available for entry into each event. Prop and Pit crews get wristbands first. Wristbands are even more limited during ISSMA events.</p>
<h2>Every volunteer</h2>
<p>Some of these apply only to competition days, while others apply to both football gamedays and competitions.</p>
<ul><li>Assist with loading and unloading instruments and equipment on the trailer.</li><li>Transport items on and off the field before and after performances.</li><li>Ensure items are properly positioned in the pit area.</li><li>Cover instruments with their protective covers and/or blankets as directed.</li><li>Allow students to handle connections (cables, auxiliary stands, accessories).</li><li>We have 2 minutes to get on and 2 minutes to get off the field — we must move quickly!</li></ul>'
WHERE kind = 'system' AND slug = 'volunteers';
