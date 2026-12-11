-- Wrong seller-code tries (src/lib/ratelimit.ts): exact counts, so 6-digit codes can't be found by trying them all.
CREATE TABLE guard_fails (
  kind TEXT NOT NULL,          -- 'seller'
  ip TEXT NOT NULL,
  at INTEGER NOT NULL          -- unix seconds
);
CREATE INDEX guard_fails_kind_at ON guard_fails (kind, at);
CREATE INDEX guard_fails_ip ON guard_fails (kind, ip, at);
