/**
 * Sync events from the band's ParentSquare calendar feed (an .ics link, set in Manage → Calendar).
 *
 * - Runs every hour (cron in wrangler.jsonc, src/worker.ts) and from the "Check now" button.
 * - Each feed entry is sorted into a kind (concert, contest, game, …) from words in its title.
 *   Only the kinds an admin ticked in Manage → Calendar come in.
 * - New entries arrive hidden as "pending"; an editor approves (shows) or dismisses them.
 * - Entries that match an event already on the site (same day, similar title) are linked to it
 *   instead of being added twice. The site keeps its title, text and photos; the date and time
 *   come from ParentSquare (times copied from the old site were 5 hours off).
 * - Later feed changes to the title, date or time are copied over unless that field was edited
 *   on the site. Approved events that vanish from the feed are hidden for review ("removed").
 */
import { env } from 'cloudflare:workers';
import { slugify } from './format';
import { today } from './db';

const DB = () => env.DB;
const TZ = 'America/Indiana/Indianapolis';

/* ---------------- event kinds ---------------- */

export const KINDS = [
  { id: 'concert', label: 'Concerts', on: true },
  { id: 'contest', label: 'Contests & competitions', on: true },
  { id: 'game', label: 'Games (pep band)', on: true },
  { id: 'parade', label: 'Parades', on: true },
  { id: 'fundraiser', label: 'Fundraisers', on: true },
  { id: 'social', label: 'Parties & banquets', on: true },
  { id: 'audition', label: 'Auditions & honor bands', on: false },
  { id: 'rehearsal', label: 'Rehearsals', on: false },
  { id: 'camp', label: 'Camps & clinics', on: false },
  { id: 'meeting', label: 'Meetings & paperwork', on: false },
  { id: 'school', label: 'School calendar (breaks, days off)', on: false },
  { id: 'other', label: 'Anything else', on: true },
] as const;
export type Kind = (typeof KINDS)[number]['id'];

/** First match wins, so the order matters ("Concert Band ISSMA Rehearsal" is a rehearsal). */
const RULES: [Kind, RegExp][] = [
  ['school', /no school|\bbreak\b|day of school|student day|nine weeks|staff development|appreciation|\bnational\b|\bmonth\b|\bweek\b|principals|nurse|communicators|lunch hero|bus driver|paraprofessional|instructional coaches|special education|president'?s day|martin luther|king day|memorial day|labor day|high school graduation|academic showcase|8th grade/i],
  ['rehearsal', /rehears|clean ?up|^winter percussion$/i],
  ['camp', /\bcamp\b|clinic|spring training|workshop/i],
  ['meeting', /meeting|interview|registration|photos|google form|application|workday|in office|training|parent preview|contact info entry/i],
  ['audition', /audition|all-state|all-region|all-district/i],
  ['game', /\bpep\b/i],
  ['parade', /parade/i],
  ['concert', /concert|showcase|graduation|performance|performers/i],
  ['contest', /competition|contest|issma|festival|solo (and|&) ensemble|prelims|finals/i],
  ['fundraiser', /fundrais|fish fry|bingo|give ?back|penny war|pancake|mattress/i],
  ['social', /party|bonfire|cookout|banquet/i],
];
export function kindOf(title: string): Kind {
  for (const [k, re] of RULES) if (re.test(title)) return k;
  return 'other';
}

/** Which lineup page (ensemble) an event belongs to, by slug. First match wins. */
const ENSEMBLES: [string, RegExp][] = [
  ['pep-band', /\bpep\b/i],
  ['winter-guard', /guard/i],
  ['winter-percussion-ensemble', /percussion|drumline/i],
  ['jazz-band', /jazz/i],
  ['marching-band', /marching|parade|band camp|drum major/i],
  ['concert-band', /concert band|wind ensemble|holiday concert|spring concert|showcase concert|preview concert|organizational|solo (and|&) ensemble|graduation|all-state|all-region|all-district/i],
  ['band-boosters', /booster|fundrais|fish fry|bingo|cookout|give ?back|penny war|pancake|mattress/i],
];
const ensembleOf = (title: string) => ENSEMBLES.find(([, re]) => re.test(title))?.[0] ?? null;

/* ---------------- settings ---------------- */

export interface CalendarSettings {
  feed_url: string;
  kinds: Kind[];
  last_sync: string | null;     // ISO time of the last check
  last_error: string | null;
  last_result: SyncResult | null;
}
export interface SyncResult { added: number; linked: number; updated: number; removed: number; counts: Partial<Record<Kind, number>> }

export const DEFAULT_CALENDAR: CalendarSettings = {
  feed_url: '', kinds: KINDS.filter((k) => k.on).map((k) => k.id), last_sync: null, last_error: null, last_result: null,
};

export async function getCalendarSettings(): Promise<CalendarSettings> {
  const row = await DB().prepare("SELECT value FROM settings WHERE key = 'calendar'").first<{ value: string }>();
  try { return { ...DEFAULT_CALENDAR, ...(row ? JSON.parse(row.value) : {}) }; } catch { return DEFAULT_CALENDAR; }
}
export async function saveCalendarSettings(s: CalendarSettings) {
  await DB().prepare("INSERT INTO settings (key, value) VALUES ('calendar', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(JSON.stringify(s)).run();
}

/** webcal:// links are plain https underneath. */
export function normalizeFeedUrl(u: string) {
  const s = u.trim().replace(/^webcals?:\/\//i, 'https://');
  if (!s) return '';
  const url = new URL(s);
  if (url.protocol !== 'https:' && url.protocol !== 'http:') throw new Error('That doesn’t look like a calendar link.');
  return url.href;
}

/* ---------------- .ics parsing ---------------- */

export interface FeedEvent { uid: string; title: string; date: string; time: string | null; body: string; kind: Kind }

const unescapeText = (s: string) => s.replace(/\\n/gi, '\n').replace(/\\([,;\\])/g, '$1').trim();

/** Turn a DTSTART into a local (Indiana) date and time. Midnight or all-day → no time. */
function when(params: string, value: string): { date: string; time: string | null } | null {
  const m = value.match(/^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})\d{2}(Z)?)?$/);
  if (!m) return null;
  const [, y, mo, d, h, mi, z] = m;
  if (/VALUE=DATE(?!-)/i.test(params) || !h) return { date: `${y}-${mo}-${d}`, time: null };
  if (z) {
    // UTC: convert to Indiana time.
    const p = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' })
      .formatToParts(new Date(Date.UTC(+y, +mo - 1, +d, +h, +mi))).map((x) => [x.type, x.value]));
    return { date: `${p.year}-${p.month}-${p.day}`, time: p.hour === '00' && p.minute === '00' ? null : `${p.hour}:${p.minute}` };
  }
  // TZID=America/New_York (or floating): Warsaw is on Eastern time too, so use it as is.
  return { date: `${y}-${mo}-${d}`, time: h === '00' && mi === '00' ? null : `${h}:${mi}` };
}

export function parseIcs(text: string): FeedEvent[] {
  const lines = text.replace(/\r\n?/g, '\n').replace(/\n[ \t]/g, '').split('\n');
  const out = new Map<string, FeedEvent>();
  let cur: Record<string, { params: string; value: string }> | null = null;
  for (const line of lines) {
    if (line === 'BEGIN:VEVENT') { cur = {}; continue; }
    if (line === 'END:VEVENT') {
      if (cur?.UID && cur.SUMMARY && cur.DTSTART && !/CANCELLED/i.test(cur.STATUS?.value ?? '')) {
        const w = when(cur.DTSTART.params, cur.DTSTART.value);
        const title = unescapeText(cur.SUMMARY.value).replace(/\s+/g, ' ').slice(0, 200);
        if (w && title && !out.has(cur.UID.value)) {
          out.set(cur.UID.value, { uid: cur.UID.value, title, ...w, body: unescapeText(cur.DESCRIPTION?.value ?? '').slice(0, 5000), kind: kindOf(title) });
        }
      }
      cur = null; continue;
    }
    if (!cur) continue;
    const i = line.indexOf(':'); if (i < 0) continue;
    const [name, ...params] = line.slice(0, i).split(';');
    if (!(name.toUpperCase() in cur)) cur[name.toUpperCase()] = { params: params.join(';'), value: line.slice(i + 1) };
  }
  return [...out.values()];
}

/* ---------------- matching existing events ---------------- */

const STOP = new Set(['the', 'and', 'of', 'a', 'at', 'vs', 'band', 'wchs']);
const words = (s: string) => new Set(s.toLowerCase().replace(/&/g, ' and ').replace(/[^a-z0-9]+/g, ' ').split(' ').filter((w) => w && !STOP.has(w)));
/** Share of the shorter title's words found in the other one (0–1). */
function similarity(a: string, b: string) {
  const A = words(a), B = words(b);
  if (!A.size || !B.size) return 0;
  let n = 0; for (const w of A) if (B.has(w)) n++;
  return n / Math.min(A.size, B.size);
}

const esc = (s: string) => s.replace(/[&<>"]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' })[c]!);
const toHtml = (s: string) => s ? s.split(/\n{2,}/).map((p) => `<p>${esc(p).replace(/\n/g, '<br>')}</p>`).join('') : '';

/* ---------------- the sync ---------------- */

interface Row {
  id: number; slug: string; title: string; date: string; time: string | null; time_tbd: number; published: number;
  source_uid: string | null; sync_state: string | null; feed_title: string | null; feed_date: string | null; feed_time: string | null;
}

export async function syncCalendar(): Promise<SyncResult> {
  const settings = await getCalendarSettings();
  if (!settings.feed_url) throw new Error('Add the ParentSquare calendar link first.');
  try {
    const res = await fetch(settings.feed_url, { headers: { accept: 'text/calendar' } });
    if (!res.ok) throw new Error(`ParentSquare answered ${res.status}. Check the calendar link.`);
    // A calendar feed is a few hundred KB; refuse anything huge so the hourly job can't run out of memory.
    if (Number(res.headers.get('content-length') || 0) > 10e6) throw new Error('That calendar is too big to read.');
    const text = await res.text();
    if (text.length > 10e6) throw new Error('That calendar is too big to read.');
    if (!text.includes('BEGIN:VCALENDAR')) throw new Error('That link didn’t return a calendar.');
    const result = await apply(parseIcs(text), new Set(settings.kinds));
    await saveCalendarSettings({ ...settings, last_sync: new Date().toISOString(), last_error: null, last_result: result });
    return result;
  } catch (e) {
    await saveCalendarSettings({ ...settings, last_sync: new Date().toISOString(), last_error: (e as Error).message });
    throw e;
  }
}

async function apply(feed: FeedEvent[], kinds: Set<string>): Promise<SyncResult> {
  const t = today();
  const upcoming = feed.filter((f) => f.date >= t);
  const result: SyncResult = { added: 0, linked: 0, updated: 0, removed: 0, counts: {} };
  for (const f of upcoming) result.counts[f.kind] = (result.counts[f.kind] ?? 0) + 1;

  const [{ results: rows }, { results: pages }] = await Promise.all([
    DB().prepare('SELECT id, slug, title, date, time, time_tbd, published, source_uid, sync_state, feed_title, feed_date, feed_time FROM events').all<Row>(),
    DB().prepare("SELECT id, slug FROM pages WHERE kind = 'about'").all<{ id: number; slug: string }>(),
  ]);
  const pageId = new Map(pages.map((p) => [p.slug, p.id]));
  const bySource = new Map(rows.filter((r) => r.source_uid).map((r) => [r.source_uid!, r]));
  const slugs = new Set(rows.map((r) => r.slug));
  const unlinked = rows.filter((r) => !r.source_uid && r.date >= t);
  const stmts: D1PreparedStatement[] = [];
  const feedUids = new Set(feed.map((f) => f.uid));

  for (const f of upcoming) {
    const row = bySource.get(f.uid);
    if (row) {
      if (row.sync_state === 'dismissed') continue;
      if (row.sync_state === 'pending' && !kinds.has(f.kind)) {
        // Its kind was unticked: drop it (it was never shown).
        stmts.push(DB().prepare('DELETE FROM events WHERE id = ?').bind(row.id), DB().prepare("DELETE FROM drafts WHERE entity = 'event' AND entity_id = ?").bind(row.id));
        continue;
      }
      // Copy feed changes into fields nobody edited on the site.
      const curTime = row.time_tbd ? null : row.time;
      const title = row.title === row.feed_title ? f.title : row.title;
      const date = row.date === row.feed_date ? f.date : row.date;
      const timeUntouched = (curTime ?? '') === (row.feed_time ?? '');
      const time = timeUntouched ? f.time : curTime;
      const back = row.sync_state === 'removed';
      const changed = title !== row.title || date !== row.date || time !== curTime || back;
      if (changed || row.feed_title !== f.title || row.feed_date !== f.date || (row.feed_time ?? null) !== f.time) {
        stmts.push(DB().prepare(`UPDATE events SET title = ?, date = ?, time = ?, time_tbd = ?, feed_title = ?, feed_date = ?, feed_time = ?, sync_kind = ?,
            published = CASE WHEN sync_state = 'removed' THEN 1 ELSE published END,
            sync_state = CASE WHEN sync_state = 'removed' THEN 'approved' ELSE sync_state END,
            updated_at = datetime('now') WHERE id = ?`)
          .bind(title, date, time, time ? 0 : 1, f.title, f.date, f.time, f.kind, row.id));
        if (changed && row.sync_state !== 'pending') result.updated++;
      }
      continue;
    }
    if (!kinds.has(f.kind)) continue;

    // Already on the site (copied from the old site or added by hand)? Link instead of duplicating.
    let best: Row | null = null, bestScore = 0;
    for (const r of unlinked) {
      if (r.date !== f.date) continue;
      const s = similarity(r.title, f.title);
      if (s > bestScore) { best = r; bestScore = s; }
    }
    if (best && bestScore >= 0.6) {
      unlinked.splice(unlinked.indexOf(best), 1);
      stmts.push(DB().prepare(`UPDATE events SET source_uid = ?, sync_state = 'approved', sync_kind = ?, feed_title = ?, feed_date = ?, feed_time = ?,
          time = ?, time_tbd = ?, updated_at = datetime('now') WHERE id = ?`)
        .bind(f.uid, f.kind, f.title, f.date, f.time, f.time, f.time ? 0 : 1, best.id));
      result.linked++;
      continue;
    }

    let slug = `${slugify(f.title)}-${f.date}`.slice(0, 90);
    for (let n = 2; slugs.has(slug); n++) slug = `${slugify(f.title)}-${f.date}-${n}`.slice(0, 90);
    slugs.add(slug);
    const ens = ensembleOf(f.title);
    stmts.push(DB().prepare(`INSERT INTO events (slug, title, date, time, time_tbd, city, state, location, page_id, body, published,
        source_uid, sync_state, sync_kind, feed_title, feed_date, feed_time)
      VALUES (?, ?, ?, ?, ?, 'Warsaw', 'IN', '', ?, ?, 0, ?, 'pending', ?, ?, ?, ?)`)
      .bind(slug, f.title, f.date, f.time, f.time ? 0 : 1, ens ? pageId.get(ens) ?? null : null, toHtml(f.body), f.uid, f.kind, f.title, f.date, f.time));
    result.added++;
  }

  // Gone from the feed (only upcoming ones: past events drop out of the feed on their own).
  for (const r of bySource.values()) {
    if (feedUids.has(r.source_uid!) || r.date < t) continue;
    if (r.sync_state === 'pending') {
      stmts.push(DB().prepare('DELETE FROM events WHERE id = ?').bind(r.id), DB().prepare("DELETE FROM drafts WHERE entity = 'event' AND entity_id = ?").bind(r.id));
    } else if (r.sync_state === 'approved') {
      stmts.push(DB().prepare("UPDATE events SET published = 0, sync_state = 'removed' WHERE id = ?").bind(r.id));
      result.removed++;
    }
  }

  for (let i = 0; i < stmts.length; i += 50) await DB().batch(stmts.slice(i, i + 50));
  return result;
}
