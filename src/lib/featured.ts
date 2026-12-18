/**
 * The featured event on the home page (Bobbie, Dec 17, 2026; mockup "Proposal A · Ticket band" on the canvas page
 * "Public site"). One event at a time, picked on its event page ("Show on the home page") or from the home page in
 * edit mode; it is stored in the `featured` setting and is live at once (like hide/show). It only shows while the
 * event is published and not yet past, so it leaves the home page by itself after the event.
 * With none chosen, or the chosen one past or hidden, the next upcoming published event shows instead; with no
 * upcoming event the section isn't shown at all (Bobbie, Dec 17, 2026).
 */
import { env } from 'cloudflare:workers';
import { today } from './db';
import { getTicketEvent, onlineStatus, money } from './tickets';
import { excerpt } from './format';

const DB = () => env.DB;
type Ev = { id: number; slug: string; title: string; date: string; time: string | null; time_tbd: number; city: string; state: string; location: string; body: string; published: number };

export async function featuredId(): Promise<number | null> {
  const row = await DB().prepare("SELECT value FROM settings WHERE key = 'featured'").first<{ value: string }>();
  try { const id = Number(JSON.parse(row?.value ?? '{}').event); return Number.isInteger(id) && id > 0 ? id : null; } catch { return null; }
}

/** The featured event's title while it's on the home page (published, not past), so the event page can name it
 *  before replacing it; null once it's past or hidden (then nothing is replaced). */
export async function eventTitle(id: number) {
  return (await DB().prepare('SELECT title FROM events WHERE id = ? AND published = 1 AND date >= ?').bind(id, today()).first<{ title: string }>())?.title ?? null;
}

/** Feature an event (only a published one that isn't past), or none. */
export async function setFeatured(eventId: number | null) {
  if (eventId !== null) {
    const e = await DB().prepare('SELECT published, date FROM events WHERE id = ?').bind(eventId).first<{ published: number; date: string }>();
    if (!e) throw new Error('That event is gone.');
    if (!e.published) throw new Error('Publish the event first: only published events can be on the home page.');
    if (e.date < today()) throw new Error('That event is over.');
  }
  await DB().prepare("INSERT INTO settings (key, value) VALUES ('featured', ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value")
    .bind(JSON.stringify({ event: eventId })).run();
}

/** Upcoming published events, for "Change featured event". */
export async function featurable() {
  const { results } = await DB().prepare('SELECT id, title, date FROM events WHERE published = 1 AND date >= ? ORDER BY date, time LIMIT 60').bind(today()).all<{ id: number; title: string; date: string }>();
  return results;
}

const COLS = 'id, slug, title, date, time, time_tbd, city, state, location, body, published';

/** The next upcoming published event (earliest date, then time), or null. */
export async function nextUpcoming() {
  return DB().prepare(`SELECT ${COLS} FROM events WHERE published = 1 AND date >= ? ORDER BY date, COALESCE(time, ''), id LIMIT 1`).bind(today()).first<Ev>();
}

/** What the home page shows: the event, its first sentence, prices and whether Buy tickets is open. `auto` when it's
 *  the next upcoming event because none is chosen (or the chosen one is past or hidden). Null when nothing is upcoming. */
export async function featuredForHome() {
  const id = await featuredId();
  let e = id ? await DB().prepare(`SELECT ${COLS} FROM events WHERE id = ?`).bind(id).first<Ev>() : null;
  let auto = false;
  if (!e || !e.published || e.date < today()) { e = await nextUpcoming(); auto = true; }
  if (!e) return null;
  const text = excerpt(e.body || '', 400);
  const first = (text.match(/^.+?[.!?](?=\s|$)/)?.[0] ?? text).trim();
  const tix = await getTicketEvent(e.id);
  const sale = tix?.tix_on ? await onlineStatus(tix) : null;
  const prices = sale ? sale.types.map((t) => `${t.name} ${t.price ? money(t.price) : 'Free'}`).join(' · ') : '';
  const closes = sale?.open && tix?.tix_close ? tix.tix_close : null;
  return { event: e, sentence: first.length > 220 ? excerpt(first, 220) : first, prices, buy: !!sale?.open, closes, auto };
}

/**
 * The black strip at the very top of the home page on phones and tablets (Bobbie, Dec 17, 2026; mockup "Proposal — slim
 * featured strip", option 1, a little taller). Turned on per event ("Banner on the home page" under Selling online).
 * Shows the featured event if its banner is on, otherwise the soonest upcoming published event with the banner on;
 * gone after the event. Tickets → the Buy box while online sales are open, else Details → the event page.
 */
export async function bannerForHome() {
  const id = await featuredId();
  // If migration 0013 isn't applied yet, the home page goes on without the strip instead of failing.
  const e = await DB().prepare(`SELECT ${COLS} FROM events WHERE published = 1 AND tix_banner = 1 AND date >= ?
    ORDER BY (id = ?) DESC, date, COALESCE(time, ''), id LIMIT 1`).bind(today(), id ?? 0).first<Ev>().catch(() => null);
  if (!e) return null;
  const tix = await getTicketEvent(e.id);
  const buy = !!(tix?.tix_on && (await onlineStatus(tix)).open);
  return { event: e, buy };
}
