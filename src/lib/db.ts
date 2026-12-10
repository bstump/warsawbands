/** Read-side data access for the public site. Admin writes live in admin-db.ts. */
import { env } from 'cloudflare:workers';

export const db = () => env.DB;

export type PageKind = 'about' | 'volunteer' | 'general' | 'system';
export interface Page {
  id: number; kind: PageKind; slug: string; title: string; summary: string;
  hero_image: string | null; body: string; contact_email: string | null;
  sort: number; published: number; updated_at: string; is_new?: boolean;
}
export interface EventRow {
  id: number; slug: string; title: string; date: string; time: string | null; time_tbd: number;
  city: string; state: string; location: string; page_id: number | null; image: string | null;
  body: string; published: number; updated_at: string; is_new?: boolean;
  /* ParentSquare sync (src/lib/calendar-sync.ts) */
  source_uid?: string | null; sync_state?: 'pending' | 'approved' | 'dismissed' | 'removed' | null; sync_kind?: string | null;
  /* joined */
  page_slug?: string | null; page_title?: string | null; page_image?: string | null;
}
export interface Media { id: number; event_id: number; url: string; caption: string; sort: number; }
export interface Sponsor { id: number; tier_id: number; name: string; url: string | null; logo: string | null; sort: number; published: number; is_new?: boolean }
export interface Tier { id: number; name: string; sort: number; published: number; sponsors: Sponsor[]; is_new?: boolean }
export type SectionType = 'text' | 'gallery' | 'video' | 'button';
export interface SectionData { heading?: string; body?: string; images?: { url: string; caption?: string }[]; video?: string; label?: string; href?: string }
export interface Section { id: number; page_id: number; type: SectionType; data: string; sort: number; published: number; is_new?: boolean }
export interface SiteSettings {
  name: string; school: string; tagline: string; address: string; phone: string; facebook: string; general_email: string | null;
}
export interface HomeSettings {
  eyebrow: string; headline: string; highlights: { title: string; body: string }[];
  events_sub: string; join_title: string; join_body: string; join_image: string | null; lineup_intro: string;
}

export async function getPage(kind: PageKind, slug: string, includeDrafts = false) {
  return db().prepare(`SELECT * FROM pages WHERE kind = ? AND slug = ? ${includeDrafts ? '' : 'AND published = 1'}`)
    .bind(kind, slug).first<Page>();
}

export async function listPages(kind: PageKind, includeDrafts = false) {
  const { results } = await db().prepare(`SELECT * FROM pages WHERE kind = ? ${includeDrafts ? '' : 'AND published = 1'} ORDER BY sort, title`)
    .bind(kind).all<Page>();
  return results;
}

const EVENT_SELECT = `SELECT e.*, p.slug AS page_slug, p.title AS page_title, p.hero_image AS page_image FROM events e LEFT JOIN pages p ON p.id = e.page_id`;

/** Today's date in Indiana (events flip to "past" after their day ends locally). */
export function today() {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Indiana/Indianapolis' }).format(new Date());
}

/**
 * hidden: include hidden events (for editors). pending: also include events from ParentSquare that are
 * waiting for approval (only the Events page asks, so they don't crowd other pages). Dismissed never show.
 */
export async function listEvents(opts: { when?: 'upcoming' | 'past' | 'all'; pageId?: number; limit?: number; hidden?: boolean; pending?: boolean } = {}) {
  const where = [opts.hidden ? "COALESCE(e.sync_state, '') != 'dismissed'" : 'e.published = 1']; const args: unknown[] = [];
  if (opts.hidden && !opts.pending) where.push("COALESCE(e.sync_state, '') != 'pending'");
  if (opts.when === 'upcoming') { where.push('e.date >= ?'); args.push(today()); }
  if (opts.when === 'past') { where.push('e.date < ?'); args.push(today()); }
  if (opts.pageId) { where.push('e.page_id = ?'); args.push(opts.pageId); }
  const order = opts.when === 'past' ? 'DESC' : 'ASC';
  const sql = `${EVENT_SELECT} WHERE ${where.join(' AND ')} ORDER BY e.date ${order}, e.time_tbd, e.time ${order}${opts.limit ? ` LIMIT ${Number(opts.limit)}` : ''}`;
  const { results } = await db().prepare(sql).bind(...args).all<EventRow>();
  return results;
}

export async function getEvent(slug: string, hidden = false) {
  return db().prepare(`${EVENT_SELECT} WHERE e.slug = ? ${hidden ? '' : 'AND e.published = 1'}`).bind(slug).first<EventRow>();
}

export async function getEventMedia(eventId: number) {
  const { results } = await db().prepare(`SELECT * FROM event_media WHERE event_id = ? ORDER BY sort, id`).bind(eventId).all<Media>();
  return results;
}

export async function listSponsors(hidden = false): Promise<Tier[]> {
  const pub = hidden ? '' : 'WHERE published = 1';
  const [t, s] = await db().batch([
    db().prepare(`SELECT * FROM sponsor_tiers ${pub} ORDER BY sort, id`),
    db().prepare(`SELECT * FROM sponsors ${pub} ORDER BY sort, id`),
  ]);
  const sponsors = s.results as unknown as Sponsor[];
  return (t.results as unknown as Tier[]).map((tier) => ({ ...tier, sponsors: sponsors.filter((x) => x.tier_id === tier.id) }))
    .filter((tier) => hidden || tier.sponsors.length);
}

export async function listSections(pageId: number, hidden = false) {
  const { results } = await db().prepare(`SELECT * FROM page_sections WHERE page_id = ? ${hidden ? '' : 'AND published = 1'} ORDER BY sort, id`).bind(pageId).all<Section>();
  return results;
}
export function sectionData(s: Section): SectionData { try { return JSON.parse(s.data) || {}; } catch { return {}; } }

export async function getSetting<T>(key: string, fallback: T): Promise<T> {
  const row = await db().prepare(`SELECT value FROM settings WHERE key = ?`).bind(key).first<{ value: string }>();
  if (!row) return fallback;
  try { return { ...fallback, ...JSON.parse(row.value) }; } catch { return fallback; }
}

export const DEFAULT_SITE: SiteSettings = {
  name: 'Warsaw Bands', school: 'Warsaw Community High School', tagline: '', address: '', phone: '', facebook: '', general_email: null,
};
export const DEFAULT_HOME: HomeSettings = {
  eyebrow: 'Warsaw Community High School', headline: 'Passion, tradition, and excellence in music.', highlights: [],
  events_sub: '', join_title: 'Join the band.', join_body: '', join_image: null, lineup_intro: '',
};

/** Everything the shared layout needs: menu, footer, contact details. One round trip. */
export async function getChrome(hidden = false) {
  const [about, general, site] = await Promise.all([listPages('about', hidden), listPages('general', hidden), getSetting('site', DEFAULT_SITE)]);
  return { about, general, site };
}
