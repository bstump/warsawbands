/** Write-side (admin) data access. All rich text is sanitized before it is stored. */
import { env } from 'cloudflare:workers';
import type { EventRow, Media, Page, PageKind, Sponsor } from './db';
import { today } from './db';
import { slugify } from './format';
import { sanitizeHtml } from './sanitize';
import { hashPassword } from './auth';

const DB = () => env.DB;
const now = () => new Date().toISOString().replace('T', ' ').slice(0, 19);
const clean = (v: unknown) => String(v ?? '').trim();
const orNull = (v: unknown) => clean(v) || null;

/* ---------------- pages ---------------- */

export async function getPageById(id: number) {
  return DB().prepare('SELECT * FROM pages WHERE id = ?').bind(id).first<Page>();
}

export async function listAllPages() {
  const { results } = await DB().prepare('SELECT id, kind, slug, title, summary, published, sort, updated_at FROM pages ORDER BY kind, sort, title').all<Page>();
  return results;
}

async function uniqueSlug(table: 'pages' | 'events', base: string, excludeId: number | null, kind?: PageKind) {
  let slug = base, n = 1;
  for (;;) {
    const sql = table === 'pages'
      ? 'SELECT id FROM pages WHERE slug = ? AND kind = ? AND id IS NOT ?'
      : 'SELECT id FROM events WHERE slug = ? AND id IS NOT ?';
    const stmt = table === 'pages' ? DB().prepare(sql).bind(slug, kind, excludeId) : DB().prepare(sql).bind(slug, excludeId);
    if (!(await stmt.first())) return slug;
    slug = `${base}-${++n}`;
  }
}

export interface PageInput {
  kind: PageKind; title: string; slug?: string; summary?: string; hero_image?: string | null;
  body?: string; contact_email?: string | null; sort?: number; published?: boolean;
}

/** Create (id = null) or update a page. System pages keep their slug. Returns the page id. */
export async function savePage(id: number | null, input: PageInput) {
  const existing = id ? await getPageById(id) : null;
  if (id && !existing) throw new Error('Page not found');
  const kind = existing?.kind ?? input.kind;
  const title = clean(input.title) || 'Untitled';
  const slug = kind === 'system' && existing
    ? existing.slug
    : await uniqueSlug('pages', slugify(clean(input.slug) || title), id, kind);
  const body = await sanitizeHtml(input.body ?? '');
  const published = kind === 'system' ? 1 : input.published ? 1 : 0;
  const vals = [title, slug, clean(input.summary), orNull(input.hero_image), body, orNull(input.contact_email), Number(input.sort) || 0, published];
  if (existing) {
    await DB().prepare('UPDATE pages SET title=?, slug=?, summary=?, hero_image=?, body=?, contact_email=?, sort=?, published=?, updated_at=? WHERE id=?')
      .bind(...vals, now(), id).run();
    return id!;
  }
  const r = await DB().prepare('INSERT INTO pages (title, slug, summary, hero_image, body, contact_email, sort, published, kind) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(...vals, kind).run();
  return Number(r.meta.last_row_id);
}

export async function setPageHero(kind: PageKind, slug: string, url: string | null) {
  await DB().prepare('UPDATE pages SET hero_image = ?, updated_at = ? WHERE kind = ? AND slug = ?').bind(url, now(), kind, slug).run();
}

export async function deletePage(id: number) {
  await DB().prepare("DELETE FROM pages WHERE id = ? AND kind <> 'system'").bind(id).run();
}

export async function nextSort(kind: PageKind) {
  return ((await DB().prepare('SELECT MAX(sort) AS m FROM pages WHERE kind = ?').bind(kind).first<{ m: number | null }>())?.m ?? -1) + 1;
}

/* ---------------- events ---------------- */

export async function listAdminEvents(when: 'upcoming' | 'past', q = '') {
  const args: unknown[] = [today()];
  let where = when === 'upcoming' ? 'e.date >= ?' : 'e.date < ?';
  if (q.trim()) { where += ' AND (e.title LIKE ? OR e.city LIKE ? OR p.title LIKE ?)'; const like = `%${q.trim()}%`; args.push(like, like, like); }
  const { results } = await DB().prepare(
    `SELECT e.*, p.title AS page_title, p.slug AS page_slug FROM events e LEFT JOIN pages p ON p.id = e.page_id
     WHERE ${where} ORDER BY e.date ${when === 'upcoming' ? 'ASC' : 'DESC'}, e.time`
  ).bind(...args).all<EventRow>();
  return results;
}

export async function getEventById(id: number) {
  return DB().prepare('SELECT e.*, p.title AS page_title, p.slug AS page_slug FROM events e LEFT JOIN pages p ON p.id = e.page_id WHERE e.id = ?')
    .bind(id).first<EventRow>();
}

export async function listMedia(eventId: number) {
  const { results } = await DB().prepare('SELECT * FROM event_media WHERE event_id = ? ORDER BY sort, id').bind(eventId).all<Media>();
  return results;
}

export interface EventInput {
  title: string; date: string; time?: string | null; time_tbd?: boolean; city?: string; state?: string;
  location?: string; page_id?: number | null; image?: string | null; body?: string; published?: boolean;
}

export function eventProblem(i: EventInput) {
  if (!clean(i.title)) return 'Give the event a name.';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(clean(i.date))) return 'Pick a date.';
  if (!i.time_tbd && !/^\d{2}:\d{2}$/.test(clean(i.time))) return 'Add a start time, or tick “Time TBD”.';
  return null;
}

/** Create (id = null) or update an event. The URL slug is set once, when the event is created. */
export async function saveEvent(id: number | null, i: EventInput) {
  const city = clean(i.city) || 'Warsaw', state = (clean(i.state) || 'IN').toUpperCase().slice(0, 2);
  const vals = [clean(i.title), clean(i.date), i.time_tbd ? null : clean(i.time), i.time_tbd ? 1 : 0, city, state,
    clean(i.location), i.page_id || null, orNull(i.image), await sanitizeHtml(i.body ?? ''), i.published ? 1 : 0];
  if (id) {
    await DB().prepare('UPDATE events SET title=?, date=?, time=?, time_tbd=?, city=?, state=?, location=?, page_id=?, image=?, body=?, published=?, updated_at=? WHERE id=?')
      .bind(...vals, now(), id).run();
    return id;
  }
  const slug = await uniqueSlug('events', `${slugify(clean(i.title))}-${slugify(city)}-${state.toLowerCase()}-${clean(i.date)}`, null);
  const r = await DB().prepare('INSERT INTO events (title, date, time, time_tbd, city, state, location, page_id, image, body, published, slug) VALUES (?,?,?,?,?,?,?,?,?,?,?,?)')
    .bind(...vals, slug).run();
  return Number(r.meta.last_row_id);
}

export async function deleteEvent(id: number) {
  await DB().batch([
    DB().prepare('DELETE FROM event_media WHERE event_id = ?').bind(id),
    DB().prepare('DELETE FROM events WHERE id = ?').bind(id),
  ]);
}

export async function copyMedia(fromEventId: number, toEventId: number) {
  await DB().prepare('INSERT INTO event_media (event_id, url, caption, sort) SELECT ?, url, caption, sort FROM event_media WHERE event_id = ?')
    .bind(toEventId, fromEventId).run();
}

export async function addMedia(eventId: number, url: string, caption = '') {
  const m = (await DB().prepare('SELECT MAX(sort) AS m FROM event_media WHERE event_id = ?').bind(eventId).first<{ m: number | null }>())?.m ?? -1;
  await DB().prepare('INSERT INTO event_media (event_id, url, caption, sort) VALUES (?,?,?,?)').bind(eventId, url, clean(caption), m + 1).run();
}

export async function updateMedia(eventId: number, items: { id: number; caption: string; sort: number }[]) {
  if (!items.length) return;
  await DB().batch(items.map((m) => DB().prepare('UPDATE event_media SET caption = ?, sort = ? WHERE id = ? AND event_id = ?')
    .bind(clean(m.caption), Number(m.sort) || 0, m.id, eventId)));
}

export async function deleteMedia(eventId: number, mediaId: number) {
  await DB().prepare('DELETE FROM event_media WHERE id = ? AND event_id = ?').bind(mediaId, eventId).run();
}

/* ---------------- sponsors ---------------- */

export async function listTiersAdmin() {
  const [t, s] = await DB().batch([
    DB().prepare('SELECT * FROM sponsor_tiers ORDER BY sort, id'),
    DB().prepare('SELECT * FROM sponsors ORDER BY sort, id'),
  ]);
  const sponsors = s.results as unknown as Sponsor[];
  return (t.results as unknown as { id: number; name: string; sort: number }[]).map((tier) => ({ ...tier, sponsors: sponsors.filter((x) => x.tier_id === tier.id) }));
}

export async function addTier(name: string) {
  const m = (await DB().prepare('SELECT MAX(sort) AS m FROM sponsor_tiers').first<{ m: number | null }>())?.m ?? 0;
  await DB().prepare('INSERT INTO sponsor_tiers (name, sort) VALUES (?, ?)').bind(clean(name) || 'New tier', m + 1).run();
}
export async function updateTier(id: number, name: string, sort: number) {
  await DB().prepare('UPDATE sponsor_tiers SET name = ?, sort = ? WHERE id = ?').bind(clean(name) || 'Tier', Number(sort) || 0, id).run();
}
export async function deleteTier(id: number) {
  await DB().batch([
    DB().prepare('DELETE FROM sponsors WHERE tier_id = ?').bind(id),
    DB().prepare('DELETE FROM sponsor_tiers WHERE id = ?').bind(id),
  ]);
}

export interface SponsorInput { tier_id: number; name: string; url?: string | null; logo?: string | null; sort?: number }
const normUrl = (u: unknown) => { const s = clean(u); if (!s) return null; return /^https?:\/\//i.test(s) ? s : `https://${s}`; };

export async function saveSponsor(id: number | null, i: SponsorInput) {
  const vals = [Number(i.tier_id), clean(i.name) || 'Sponsor', normUrl(i.url), orNull(i.logo), Number(i.sort) || 0];
  if (id) await DB().prepare('UPDATE sponsors SET tier_id=?, name=?, url=?, logo=?, sort=? WHERE id=?').bind(...vals, id).run();
  else await DB().prepare('INSERT INTO sponsors (tier_id, name, url, logo, sort) VALUES (?,?,?,?,?)').bind(...vals).run();
}
export async function deleteSponsor(id: number) {
  await DB().prepare('DELETE FROM sponsors WHERE id = ?').bind(id).run();
}

/* ---------------- settings ---------------- */

export async function saveSetting(key: string, value: unknown) {
  await DB().prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value')
    .bind(key, JSON.stringify(value)).run();
}

/* ---------------- messages ---------------- */

export interface Message { id: number; department: string; name: string; email: string; subject: string; body: string; is_read: number; created_at: string }

export async function listMessages() {
  const { results } = await DB().prepare('SELECT * FROM messages ORDER BY created_at DESC, id DESC LIMIT 500').all<Message>();
  return results;
}
export async function setMessageRead(id: number, read: boolean) {
  await DB().prepare('UPDATE messages SET is_read = ? WHERE id = ?').bind(read ? 1 : 0, id).run();
}
export async function deleteMessage(id: number) {
  await DB().prepare('DELETE FROM messages WHERE id = ?').bind(id).run();
}

/* ---------------- users ---------------- */

export interface UserRow { id: number; email: string; name: string; role: 'admin' | 'editor'; created_at: string; last_seen: number | null }

export async function listUsers() {
  const { results } = await DB().prepare(`SELECT u.id, u.email, u.name, u.role, u.created_at,
    (SELECT MAX(expires_at) FROM sessions s WHERE s.user_id = u.id) AS last_seen FROM users u ORDER BY u.created_at`).all<UserRow>();
  return results;
}
export async function createUser(email: string, name: string, password: string, role: 'admin' | 'editor' = 'admin') {
  await DB().prepare('INSERT INTO users (email, name, password_hash, role) VALUES (?, ?, ?, ?)')
    .bind(clean(email).toLowerCase(), clean(name), await hashPassword(password), role).run();
}
export async function setRole(id: number, role: 'admin' | 'editor') {
  await DB().prepare('UPDATE users SET role = ? WHERE id = ?').bind(role, id).run();
}
export async function adminCount() {
  return (await DB().prepare("SELECT COUNT(*) AS n FROM users WHERE role = 'admin'").first<{ n: number }>())?.n ?? 0;
}
export async function deleteUser(id: number) {
  await DB().batch([
    DB().prepare('DELETE FROM sessions WHERE user_id = ?').bind(id),
    DB().prepare('DELETE FROM users WHERE id = ?').bind(id),
  ]);
}
export async function setPassword(id: number, password: string) {
  await DB().prepare('UPDATE users SET password_hash = ? WHERE id = ?').bind(await hashPassword(password), id).run();
}
export async function getPasswordHash(id: number) {
  return (await DB().prepare('SELECT password_hash FROM users WHERE id = ?').bind(id).first<{ password_hash: string }>())?.password_hash ?? '';
}

/* ---------------- dashboard ---------------- */

export async function dashboardCounts() {
  const t = today();
  const [a, b, c] = await DB().batch([
    DB().prepare('SELECT SUM(date >= ?) AS upcoming, SUM(date < ?) AS past FROM events').bind(t, t),
    DB().prepare('SELECT COUNT(*) AS n FROM sponsors'),
    DB().prepare('SELECT SUM(is_read = 0) AS unread, COUNT(*) AS total FROM messages'),
  ]);
  const ev = (a.results[0] ?? {}) as { upcoming: number; past: number };
  const sp = (b.results[0] ?? {}) as { n: number };
  const ms = (c.results[0] ?? {}) as { unread: number; total: number };
  return { upcoming: ev.upcoming ?? 0, past: ev.past ?? 0, sponsors: sp.n ?? 0, unread: ms.unread ?? 0, messages: ms.total ?? 0 };
}
