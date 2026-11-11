-- Warsaw Bands schema

-- Every editable page. kind:
--   about      ensembles and boosters (About menu, /about/:slug)
--   volunteer  volunteer positions (/volunteers/:slug)
--   general    footer pages like policies (/pages/:slug)
--   system     fixed pages whose intro text is editable: home, events, sponsors, contact, volunteers
CREATE TABLE pages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL CHECK (kind IN ('about','volunteer','general','system')),
  slug TEXT NOT NULL,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',       -- short line used in menus and cards
  hero_image TEXT,                        -- URL of the header photo
  body TEXT NOT NULL DEFAULT '',          -- rich text (HTML from the editor)
  contact_email TEXT,                     -- About pages: where contact form messages go
  sort INTEGER NOT NULL DEFAULT 0,
  published INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE (kind, slug)
);

CREATE TABLE events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,
  title TEXT NOT NULL,
  date TEXT NOT NULL,                     -- YYYY-MM-DD
  time TEXT,                              -- HH:MM (24h), NULL when time_tbd
  time_tbd INTEGER NOT NULL DEFAULT 0,
  city TEXT NOT NULL DEFAULT 'Warsaw',
  state TEXT NOT NULL DEFAULT 'IN',
  location TEXT NOT NULL DEFAULT '',      -- full venue / address line
  page_id INTEGER REFERENCES pages(id) ON DELETE SET NULL,  -- ensemble (About page)
  image TEXT,
  body TEXT NOT NULL DEFAULT '',
  published INTEGER NOT NULL DEFAULT 1,
  updated_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX events_date ON events(date);
CREATE INDEX events_page ON events(page_id);

CREATE TABLE event_media (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  event_id INTEGER NOT NULL REFERENCES events(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  caption TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX event_media_event ON event_media(event_id);

CREATE TABLE sponsor_tiers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  sort INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE sponsors (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tier_id INTEGER NOT NULL REFERENCES sponsor_tiers(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  url TEXT,
  logo TEXT,
  sort INTEGER NOT NULL DEFAULT 0
);

-- Small editable values: home page text, contact details, etc. value is JSON.
CREATE TABLE settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

CREATE TABLE messages (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  department TEXT NOT NULL,
  name TEXT NOT NULL,
  email TEXT NOT NULL,
  subject TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  is_read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE COLLATE NOCASE,
  name TEXT NOT NULL DEFAULT '',
  password_hash TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE sessions (
  id TEXT PRIMARY KEY,                    -- SHA-256 of the cookie token
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  expires_at INTEGER NOT NULL             -- unix seconds
);
