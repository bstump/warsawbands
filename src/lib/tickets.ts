/**
 * Ticket sales (mockups: design canvas page "Tickets").
 * - Editors make numbered ticket blocks for students; each ticket has its own code + QR code.
 * - Students have a 6-digit seller code (no account). Buyers enter it, or use the student's link, so online sales count for them.
 * - Online buyers fill in our checkout, pay on GiveButter; GiveButter's webhook marks the order paid.
 * - The door scanner checks tickets in (and keeps a copy of the list for when the internet is down).
 * - Each event has ticket types (Adult, Child, …) with their own prices. Paper tickets get their type when the sale is
 *   recorded; online tickets get it from the order. A ticket keeps the price it sold for.
 */
import { env } from 'cloudflare:workers';
import qrcode from 'qrcode-generator';
import { overLimit, clientIp, guessingPaused, noteWrongGuess } from './ratelimit';

const DB = () => env.DB;
export const nowSql = () => new Date().toISOString().replace('T', ' ').slice(0, 19);

export interface TicketEvent {
  id: number; slug: string; title: string; date: string; time: string | null; time_tbd: number; location: string; city: string; state: string;
  tix_on: number; tix_price: number; tix_limit: number | null; tix_online: number; tix_close: string | null;
  tix_name: string | null; tix_note: string | null; gb_url: string | null; gb_code: string | null; tix_banner: number;
}
export interface Student { id: number; name: string; code: string; active: number; created_at: string }
export interface Block { id: number; event_id: number; letter: string; student_id: number | null; first_no: number; last_no: number; printed_at: string | null; created_at: string }
export interface Ticket {
  id: number; event_id: number; no: number; code: string; block_id: number | null; order_id: number | null; seller_id: number | null;
  buyer_name: string; buyer_contact: string; paid_by: string | null; sold_at: string | null; issued_at: string; checked_in_at: string | null; void: number;
  type_id: number | null; price: number | null;
}
export interface TicketType { id: number; event_id: number; name: string; note: string; price: number; sort: number; active: number; online: number }
/** Sold online: has a price (GiveButter can't take $0) and isn't set to Paper only. */
export const soldOnline = (t: Pick<TicketType, 'price' | 'online'>) => t.price > 0 && !!t.online;
/** An order's tickets by type: t = type id, q = how many, p = cents each. */
export type Item = { t: number; q: number; p: number };
export interface Order {
  id: number; event_id: number; token: string; name: string; email: string; phone: string; qty: number; amount: number;
  seller_id: number | null; status: 'pending' | 'paid' | 'refunded'; gb_tid: string | null; created_at: string; paid_at: string | null; refunded: number; items: string;
  /** Tickets still owed after a payment that didn't cover them all (JSON like items), or null. */
  short?: string | null;
}

/* ---------- formatting ---------- */
export const money = (cents: number) => `$${(cents / 100).toFixed(cents % 100 ? 2 : 0)}`;
export const money2 = (cents: number) => `$${(cents / 100).toFixed(2)}`;
export const no4 = (n: number) => String(n).padStart(4, '0');
export const codeSpaced = (c: string) => `${c.slice(0, 3)} ${c.slice(3)}`;
/** "Jan 6, 2027 · 3:14 PM" in Indiana time, from a UTC 'YYYY-MM-DD HH:MM:SS'. */
export function stamp(utc: string | null, withYear = true) {
  if (!utc) return '';
  const d = new Date(utc.replace(' ', 'T') + 'Z');
  const day = d.toLocaleDateString('en-US', { month: 'short', day: 'numeric', ...(withYear ? { year: 'numeric' } : {}), timeZone: 'America/Indiana/Indianapolis' });
  const t = d.toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', timeZone: 'America/Indiana/Indianapolis' });
  return `${day}, ${t}`;
}
/** Short name for lists: "Maya R." */
export const shortName = (n: string | null | undefined) => {
  if (!n) return '';
  const p = n.trim().split(/\s+/);
  return p.length > 1 ? `${p[0]} ${p[p.length - 1][0]}.` : p[0];
};
/** "Abbott, Ryan" for the door list. */
export const lastFirst = (n: string) => {
  const p = n.trim().split(/\s+/);
  return p.length > 1 ? `${p[p.length - 1]}, ${p.slice(0, -1).join(' ')}` : n.trim();
};
/** "0076–0079" or "0080, 0081" or "0031" */
export function ranges(nums: number[]) {
  const s = [...nums].sort((a, b) => a - b);
  if (s.length === 2 && s[1] === s[0] + 1) return `${no4(s[0])}, ${no4(s[1])}`;
  const out: string[] = []; let i = 0;
  while (i < s.length) {
    let j = i; while (j + 1 < s.length && s[j + 1] === s[j] + 1) j++;
    out.push(j > i ? `${no4(s[i])}–${no4(s[j])}` : no4(s[i])); i = j + 1;
  }
  return out.join(', ');
}

/** The QR code for a ticket as an SVG string (black on white, prints fine). */
export function qrSvg(text: string, px = 86) {
  const q = qrcode(0, 'M'); q.addData(text); q.make();
  const n = q.getModuleCount(), quiet = 2, size = n + quiet * 2;
  let d = '';
  for (let y = 0; y < n; y++) for (let x = 0; x < n; x++) if (q.isDark(y, x)) d += `M${x + quiet} ${y + quiet}h1v1h-1z`;
  return `<svg width="${px}" height="${px}" viewBox="0 0 ${size} ${size}" role="img" aria-label="Ticket QR code" shape-rendering="crispEdges" style="display:block;background:#fff"><path d="${d}" fill="#000"/></svg>`;
}

/* ---------- codes ---------- */
const ALPHA = 'ACDEFGHJKMNPQRTUVWXY34679'; // no 0/O, 1/I/L, 2/Z, 5/S, 8/B
function randomCode() {
  const b = crypto.getRandomValues(new Uint8Array(8));
  return [...b].map((x) => ALPHA[x % ALPHA.length]).join('');
}
/** Ticket codes are stored without the dash; shown as "7MDF-C4JM". */
export const showCode = (c: string) => `${c.slice(0, 4)}-${c.slice(4)}`;
export const cleanCode = (s: string) => String(s ?? '').toUpperCase().replace(/[^A-Z0-9]/g, '');

async function newStudentCode() {
  for (let i = 0; i < 50; i++) {
    const n = crypto.getRandomValues(new Uint32Array(1))[0] % 900000 + 100000;
    const code = String(n);
    if (!(await DB().prepare('SELECT 1 FROM students WHERE code = ?').bind(code).first())) return code;
  }
  throw new Error('Could not make a new code. Try again.');
}

/* ---------- events ---------- */
export async function getTicketEvent(id: number) {
  return DB().prepare('SELECT * FROM events WHERE id = ?').bind(id).first<TicketEvent>();
}
export async function getTicketEventBySlug(slug: string) {
  return DB().prepare('SELECT * FROM events WHERE slug = ?').bind(slug).first<TicketEvent>();
}
export interface TicketSettings { tix_on: boolean; tix_limit: number | null; tix_online: boolean; tix_close: string | null; tix_note: string; gb_url: string; tix_banner: boolean }
/** "givebutter.com/fishfry27", "http://www.givebutter.com/fishfry27?x=1" → "https://givebutter.com/fishfry27". */
export function cleanGbUrl(raw: string | null) {
  const t = String(raw ?? '').trim();
  if (!t) return null;
  const bad = new Error('Paste the event’s GiveButter page link, like https://givebutter.com/fishfry27.');
  let u: URL;
  try { u = new URL(/^[a-z]+:\/\//i.test(t) ? t : `https://${t}`); } catch { throw bad; }
  const host = u.hostname.toLowerCase().replace(/^www\./, '');
  if (!(host === 'givebutter.com' || host.endsWith('.givebutter.com')) || u.pathname.replace(/\/+/g, '') === '') throw bad;
  return `https://${host}${u.pathname.replace(/\/+$/, '')}`;
}
/** Why the public Buy box is or isn't showing (for the editors' Tickets section). */
export async function onlineNote(e: TicketEvent) {
  const st = await onlineStatus(e);
  if (st.open) return { open: true, text: 'Online sales are open: visitors see the Buy tickets box on this page.' };
  const why = !e.tix_online ? 'Sell online is off.'
    : !e.gb_url ? 'Add the GiveButter campaign link below to open online sales.'
    : !st.types.some((t) => t.price > 0) ? 'Give a ticket type a price to open online sales.'
    : !st.priced.length ? 'Every ticket type is paper only, so there’s nothing to sell online.'
    : st.soldOut ? 'All tickets are taken, so online sales are closed.'
    : st.closed ? 'The online sales close time has passed.' : 'Online sales are closed.';
  return { open: false, text: `The Buy tickets box isn’t showing: ${why}` };
}
/** 'YYYY-MM-DDTHH:MM' that is a real date and time. */
const validLocalTime = (t: string) => {
  const m = /^(\d{4})-(\d{2})-(\d{2})T(\d{2}):(\d{2})$/.exec(t);
  if (!m) return false;
  const d = new Date(Date.UTC(+m[1], +m[2] - 1, +m[3], +m[4], +m[5]));
  return d.getUTCFullYear() === +m[1] && d.getUTCMonth() === +m[2] - 1 && d.getUTCDate() === +m[3] && +m[4] < 24 && +m[5] < 60;
};
export async function saveTicketSettings(eventId: number, s: Partial<TicketSettings>) {
  const cur = await getTicketEvent(eventId);
  if (!cur) throw new Error('Event not found.');
  // A limit is a whole number of tickets (blank: no limit); the close time is local 'YYYY-MM-DDTHH:MM' (blank: none).
  if (s.tix_limit !== undefined && s.tix_limit !== null && String(s.tix_limit).trim() !== '' && !(Number(String(s.tix_limit).trim()) >= 0))
    throw new Error('Use a whole number of tickets for the limit, or leave it blank.');
  if (s.tix_close !== undefined && s.tix_close !== null && s.tix_close !== '' && !validLocalTime(String(s.tix_close)))
    throw new Error('Pick a date and time for online sales to close, or leave it blank.');
  const v = {
    tix_on: s.tix_on === undefined ? cur.tix_on : s.tix_on ? 1 : 0,
    tix_limit: s.tix_limit === undefined ? cur.tix_limit : s.tix_limit ? Math.max(1, Math.round(Number(s.tix_limit))) : null,
    tix_online: s.tix_online === undefined ? cur.tix_online : s.tix_online ? 1 : 0,
    tix_close: s.tix_close === undefined ? cur.tix_close : s.tix_close || null,
    tix_note: s.tix_note === undefined ? cur.tix_note : String(s.tix_note).trim().slice(0, 120) || null,
    gb_url: s.gb_url === undefined ? cur.gb_url : String(s.gb_url).trim() || null,
    tix_banner: s.tix_banner === undefined ? cur.tix_banner : s.tix_banner ? 1 : 0,
  };
  if (s.gb_url !== undefined) v.gb_url = cleanGbUrl(v.gb_url);
  const gb_code = v.gb_url ? (new URL(v.gb_url).pathname.replace(/\/+$/, '').split('/').pop() || null) : null;
  if (v.tix_limit !== null) {
    const used = await issuedCount(eventId);
    if (v.tix_limit < used) throw new Error(`${used} tickets are already made, so the limit can’t be lower than that.`);
  }
  await DB().prepare(`UPDATE events SET tix_on=?, tix_limit=?, tix_online=?, tix_close=?, tix_note=?, gb_url=?, gb_code=?, tix_banner=? WHERE id=?`)
    .bind(v.tix_on, v.tix_limit, v.tix_online, v.tix_close, v.tix_note, v.gb_url, gb_code, v.tix_banner, eventId).run();
  // Turning tickets on for the first time starts the event with one type to fill in.
  if (v.tix_on && !(await listTypes(eventId, true)).length) {
    await DB().prepare("INSERT INTO ticket_types (event_id, name, price) VALUES (?, 'General admission', 0)").bind(eventId).run();
  }
}

/* ---------- ticket types ---------- */
export const MAX_TYPES = 6;
/** The event's ticket types in order (removed ones too with `all`, for old tickets). */
export async function listTypes(eventId: number, all = false) {
  const { results } = await DB().prepare(`SELECT * FROM ticket_types WHERE event_id = ? ${all ? '' : 'AND active = 1'} ORDER BY sort, id`).bind(eventId).all<TicketType>();
  return results;
}
/** "$12" or "$12 · Ages 5–12" */
export const typeLine = (t: TicketType) => `${money(t.price)}${t.note ? ` · ${t.note}` : ''}`;
/** "2 Adult · 1 Child" from type names in ticket order (or "" when every ticket is the same, unnamed or one type). */
export function mix(names: (string | null | undefined)[], always = false) {
  const m = new Map<string, number>();
  for (const n of names) if (n) m.set(n, (m.get(n) ?? 0) + 1);
  if (!always && m.size < 2) return '';
  return [...m].map(([n, q]) => `${q} ${n}`).join(' · ');
}
/** Ticket types of an event with sales: a sold ticket (paper or online, voided later or not) or a paid or refunded
 *  online order that includes it. These can't be removed. */
export async function typesWithSales(eventId: number) {
  const { results } = await DB().prepare(`SELECT type_id AS id FROM tickets WHERE event_id = ?1 AND type_id IS NOT NULL AND sold_at IS NOT NULL
    UNION SELECT CAST(json_extract(j.value, '$.t') AS INTEGER) FROM ticket_orders o, json_each(o.items) j
    WHERE o.event_id = ?1 AND o.status IN ('paid', 'refunded')`).bind(eventId).all<{ id: number }>();
  return new Set(results.map((r) => Number(r.id)));
}
/** Save the whole list of types from the editor (in order). Types left out are deleted, or hidden if tickets use them;
 *  one with sales can't be left out. */
export async function saveTypes(eventId: number, rows: { id?: number | null; name: string; note?: string; price: number; online?: boolean }[]) {
  if (!rows.length) throw new Error('Keep at least one ticket type.');
  if (rows.length > MAX_TYPES) throw new Error(`Up to ${MAX_TYPES} ticket types fit on a printed ticket.`);
  const clean = rows.map((r) => {
    const name = String(r.name ?? '').trim().slice(0, 40), note = String(r.note ?? '').trim().slice(0, 60);
    const price = Math.round(Number(r.price));
    if (!name) throw new Error('Give each ticket type a name.');
    if (!Number.isFinite(price) || price < 0 || price > 100000) throw new Error(`Use a price like 12.00 for ${name}.`);
    return { id: r.id ? Number(r.id) : null, name, note, price, online: r.online === false ? 0 : 1 };
  });
  const lower = clean.map((r) => r.name.toLowerCase());
  if (new Set(lower).size !== lower.length) throw new Error('Two ticket types have the same name.');
  const have = await listTypes(eventId, true);
  const stmts = [];
  for (const [i, r] of clean.entries()) {
    if (r.id && have.some((h) => h.id === r.id)) stmts.push(DB().prepare('UPDATE ticket_types SET name = ?, note = ?, price = ?, online = ?, sort = ?, active = 1 WHERE id = ? AND event_id = ?').bind(r.name, r.note, r.price, r.online, i, r.id, eventId));
    else stmts.push(DB().prepare('INSERT INTO ticket_types (event_id, name, note, price, online, sort) VALUES (?,?,?,?,?,?)').bind(eventId, r.name, r.note, r.price, r.online, i));
  }
  // A type with sales can't be removed (Bobbie, Dec 17, 2026): its sold tickets and orders need it.
  const sold = await typesWithSales(eventId);
  const gone = have.filter((h) => h.active && !clean.some((r) => r.id === h.id));
  const blocked = gone.find((h) => sold.has(h.id));
  if (blocked) throw new Error(`${blocked.name} has sales, so it can’t be removed.`);
  for (const h of gone) {
    const used = await DB().prepare(`SELECT 1 FROM tickets WHERE type_id = ?1 UNION SELECT 1 FROM ticket_orders o, json_each(o.items) j
      WHERE o.event_id = ?2 AND json_extract(j.value, '$.t') = ?1 LIMIT 1`).bind(h.id, eventId).first();
    stmts.push(used ? DB().prepare('UPDATE ticket_types SET active = 0 WHERE id = ?').bind(h.id) : DB().prepare('DELETE FROM ticket_types WHERE id = ?').bind(h.id));
  }
  await DB().batch(stmts);
  return listTypes(eventId);
}
export const parseItems = (o: Pick<Order, 'items'>) => { try { return (JSON.parse(o.items || '[]') as Item[]).filter((i) => i.q > 0); } catch { return []; } };
/** The tickets a payment covers, dearest first: never more than ordered, nor than `maxQty` (GiveButter's count, if any). */
export function coverItems(items: Item[], paid: number, maxQty = 0) {
  const each = items.flatMap((i) => Array<Item>(i.q).fill({ ...i, q: 1 })).sort((a, b) => b.p - a.p);
  const keep: Item[] = []; let sum = 0;
  for (const it of each) {
    if (maxQty && keep.length >= maxQty) break;
    if (sum + it.p > paid) continue;
    sum += it.p; keep.push(it);
  }
  const out: Item[] = [];
  for (const it of keep) { const o = out.find((x) => x.t === it.t && x.p === it.p); if (o) o.q++; else out.push({ ...it }); }
  return out;
}

/** Online sales are open: selling on, online on, GiveButter linked, before the close time, tickets left. */
export async function onlineStatus(e: TicketEvent) {
  const left = e.tix_limit ? Math.max(0, e.tix_limit - (await issuedCount(e.id))) : null;
  const localNow = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Indiana/Indianapolis', dateStyle: 'short', timeStyle: 'short' }).format(new Date()).replace(' ', 'T');
  const closed = !!e.tix_close && localNow >= e.tix_close;
  const types = await listTypes(e.id);
  const priced = types.filter(soldOnline); // the types sold online; the rest (free or set to Paper only) are paper only
  const paperOnly = types.filter((t) => !soldOnline(t));
  const open = !!e.tix_on && !!e.tix_online && !!e.gb_url && !closed && left !== 0 && priced.length > 0;
  return { open, left, closed, soldOut: left === 0, types, priced, paperOnly };
}

export async function issuedCount(eventId: number) {
  return (await DB().prepare('SELECT COUNT(*) AS n FROM tickets WHERE event_id = ? AND void = 0').bind(eventId).first<{ n: number }>())?.n ?? 0;
}
async function nextNo(eventId: number) {
  return ((await DB().prepare('SELECT MAX(no) AS n FROM tickets WHERE event_id = ?').bind(eventId).first<{ n: number | null }>())?.n ?? 0) + 1;
}
const LETTERS = (i: number) => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

/** Insert `count` tickets numbered from `first`, with fresh unique codes. */
async function insertTickets(eventId: number, first: number, count: number, fields: { block_id?: number | null; order_id?: number | null; seller_id?: number | null; buyer_name?: string; buyer_contact?: string; paid_by?: string | null; sold_at?: string | null; type_id?: number | null; price?: number | null }) {
  const issued = nowSql();
  const stmts = [];
  for (let i = 0; i < count; i++) {
    stmts.push(DB().prepare(`INSERT INTO tickets (event_id, no, code, block_id, order_id, seller_id, buyer_name, buyer_contact, paid_by, sold_at, issued_at, type_id, price) VALUES (?,?,?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(eventId, first + i, randomCode(), fields.block_id ?? null, fields.order_id ?? null, fields.seller_id ?? null, fields.buyer_name ?? '', fields.buyer_contact ?? '', fields.paid_by ?? null, fields.sold_at ?? null, issued, fields.type_id ?? null, fields.price ?? null));
  }
  for (let i = 0; i < stmts.length; i += 50) await DB().batch(stmts.slice(i, i + 50));
}

/* ---------- blocks ---------- */
/** Blocks always take the next free numbers (editors can't pick a start, so blocks never overlap). */
export async function blockPlan(eventId: number, studentIds: number[], perStudent: number) {
  const first = await nextNo(eventId);
  const { n } = (await DB().prepare('SELECT COUNT(*) AS n FROM ticket_blocks WHERE event_id = ?').bind(eventId).first<{ n: number }>())!;
  return studentIds.map((sid, i) => ({ student_id: sid, letter: LETTERS(n + i), first_no: first + i * perStudent, last_no: first + (i + 1) * perStudent - 1 }));
}
/** How many tickets of each type every student's block gets, e.g. [{type_id: adult, n: 15}, {type_id: child, n: 10}]. */
export type BlockMix = { type_id: number; n: number }[];
/** Check a block mix against the event's types: known types only, in the types' order, none at 0. A plain number is
 *  that many tickets of the first type. */
export async function cleanMix(eventId: number, mix: BlockMix | number) {
  const types = await listTypes(eventId);
  if (!types.length) throw new Error('Add a ticket type first.');
  const want = typeof mix === 'number' ? [{ type_id: types[0].id, n: mix }] : mix;
  for (const m of want) {
    if (!types.some((t) => t.id === Number(m.type_id))) throw new Error('That ticket type is gone. Reload the page and try again.');
    if (!(Number.isInteger(Number(m.n)) && Number(m.n) >= 0 && Number(m.n) <= 500)) throw new Error('Use a number from 0 to 500 for each ticket type.');
  }
  const out = types.map((t) => ({ type: t, n: want.filter((m) => Number(m.type_id) === t.id).reduce((k, m) => k + Number(m.n), 0) })).filter((m) => m.n > 0);
  const per = out.reduce((k, m) => k + m.n, 0);
  if (!(per >= 1 && per <= 500)) throw new Error('Tickets per student: use a total from 1 to 500.');
  return { mix: out, per };
}
/** Manage → Students on an event page: the event, if it sells tickets, with its ticket types (a count for each). */
export async function blockEventInfo(eventId: number) {
  const e = await DB().prepare('SELECT id, title, slug FROM events WHERE id = ? AND tix_on = 1').bind(eventId).first<{ id: number; title: string; slug: string }>();
  if (!e) return null;
  return { ...e, types: (await listTypes(eventId)).map((t) => ({ id: t.id, name: t.name, price: t.price })) };
}
/** The checks makeBlocks does, without making anything: the event sells tickets, the counts are allowed, the limit holds. */
export async function checkBlocks(eventId: number, students: number, mix: number | BlockMix) {
  const e = await getTicketEvent(eventId);
  if (!e || !e.tix_on) throw new Error('Pick an event that sells tickets.');
  if (typeof mix === 'number' && !(Number.isInteger(mix) && mix >= 1 && mix <= 500)) throw new Error('Tickets per student: use a number from 1 to 500.');
  const { per } = await cleanMix(eventId, mix);
  if (e.tix_limit && (await issuedCount(eventId)) + students * per > e.tix_limit) throw new Error(`That’s more than the ${e.tix_limit} tickets set for this event.`);
}
export async function makeBlocks(eventId: number, studentIds: number[], perOrMix: number | BlockMix) {
  const e = await getTicketEvent(eventId);
  if (!e) throw new Error('Event not found.');
  if (!studentIds.length) throw new Error('Pick at least one student.');
  // Each block is numbered in one run, grouped by type in the types' order (Adult #0161–0175, then Child #0176–0185).
  const { mix, per: perStudent } = await cleanMix(eventId, perOrMix);
  const total = studentIds.length * perStudent;
  if (e.tix_limit && (await issuedCount(eventId)) + total > e.tix_limit) throw new Error(`That’s more than the ${e.tix_limit} tickets set for this event.`);
  // All the blocks and their tickets go in as one batch (one transaction): all or nothing. If an online order takes
  // the same numbers at that moment, the batch is refused (numbers are unique per event); plan again and retry.
  for (let attempt = 1; ; attempt++) {
    const plan = await blockPlan(eventId, studentIds, perStudent);
    const stmts = plan.flatMap((p) => [
      DB().prepare('INSERT INTO ticket_blocks (event_id, letter, student_id, first_no, last_no) VALUES (?,?,?,?,?)').bind(eventId, p.letter, p.student_id, p.first_no, p.last_no),
      ...mix.map((m, k) => DB().prepare(`INSERT INTO tickets (event_id, no, code, block_id, seller_id, issued_at, type_id, price)
          SELECT ?, ? + CAST(key AS INTEGER), value, (SELECT id FROM ticket_blocks WHERE event_id = ? AND first_no = ? ORDER BY id DESC LIMIT 1), ?, ?, ?, ? FROM json_each(?)`)
        .bind(eventId, p.first_no + mix.slice(0, k).reduce((o, x) => o + x.n, 0), eventId, p.first_no, p.student_id, nowSql(), m.type.id, m.type.price, JSON.stringify(Array.from({ length: m.n }, randomCode)))),
    ]);
    try {
      await DB().batch(stmts);
    } catch (err) {
      const clash = /UNIQUE[^]*tickets\.(no|event_id|code)/i.test(String(err));
      if (!clash || attempt >= 4) throw err;
      continue;
    }
    // The new blocks' ids, by their first numbers (one range query: D1 allows only 100 values in a query).
    const firsts = new Set(plan.map((p) => p.first_no));
    const { results } = await DB().prepare('SELECT id, first_no FROM ticket_blocks WHERE event_id = ? AND first_no BETWEEN ? AND ? ORDER BY first_no')
      .bind(eventId, Math.min(...firsts), Math.max(...firsts)).all<{ id: number; first_no: number }>();
    return results.filter((r) => firsts.has(r.first_no)).map((r) => r.id);
  }
}
export async function reassignBlock(blockId: number, studentId: number) {
  await needsOpenTickets(blockId, 'reassigned');
  await DB().batch([
    DB().prepare('UPDATE ticket_blocks SET student_id = ? WHERE id = ?').bind(studentId, blockId),
    DB().prepare('UPDATE tickets SET seller_id = ? WHERE block_id = ?').bind(studentId, blockId),
  ]);
}
/** Throws when every ticket in the block is sold or void: there's nothing to reassign or take back. */
async function needsOpenTickets(blockId: number, what: string) {
  const b = await DB().prepare(`SELECT b.letter, (SELECT COUNT(*) FROM tickets t WHERE t.block_id = b.id AND t.void = 0 AND t.sold_at IS NULL) AS open
    FROM ticket_blocks b WHERE b.id = ?`).bind(blockId).first<{ letter: string; open: number }>();
  if (!b) throw new Error('That block is gone. Reload the page and try again.');
  if (!b.open) throw new Error(`Every ticket in block ${b.letter} is sold or void, so it can’t be ${what}.`);
}
/** The student hands back the tickets they didn't sell: those can't be used at the door any more. */
export async function takeBackUnsold(blockId: number) {
  await needsOpenTickets(blockId, 'taken back');
  // A ticket already scanned at the door was used, so it isn't taken back (its sale can still be recorded).
  const r = await DB().prepare('UPDATE tickets SET void = 1 WHERE block_id = ? AND sold_at IS NULL AND checked_in_at IS NULL AND void = 0').bind(blockId).run();
  return r.meta.changes ?? 0;
}
export async function voidBlock(blockId: number) {
  await DB().prepare('UPDATE tickets SET void = 1 WHERE block_id = ?').bind(blockId).run();
}
export async function markPrinted(eventId: number, blockIds: number[]) {
  blockIds = [...new Set(blockIds.map(Number).filter((n) => Number.isInteger(n) && n > 0))];
  if (!blockIds.length) return;
  // In groups of 90: D1 allows only 100 values in one query (printing 112 blocks at once failed, Dec 17, 2026).
  const t = nowSql(), stmts = [];
  for (let i = 0; i < blockIds.length; i += 90) {
    const ids = blockIds.slice(i, i + 90);
    stmts.push(DB().prepare(`UPDATE ticket_blocks SET printed_at = ? WHERE event_id = ? AND id IN (${ids.map(() => '?').join(',')}) AND printed_at IS NULL`).bind(t, eventId, ...ids));
  }
  await DB().batch(stmts);
}

/** Editors' block sales list: set or clear each ticket's buyer. */
type SaleRow = { id: number; name: string; contact: string; paid_by: string; sold: boolean; type_id?: number | null };
/** The updates for one block's Sales rows (each only touches a ticket of that block). */
async function blockSalesStmts(blockId: number, rows: SaleRow[]) {
  const b = await DB().prepare('SELECT event_id FROM ticket_blocks WHERE id = ?').bind(blockId).first<{ event_id: number }>();
  if (!b) throw new Error('That block is gone.');
  const types = await listTypes(b.event_id, true), live = types.filter((x) => x.active);
  const t = nowSql();
  return rows.map((r) => {
    // Unsold again: the buyer goes, the printed type and price stay.
    if (!(r.sold || r.name.trim())) return DB().prepare("UPDATE tickets SET buyer_name = '', buyer_contact = '', paid_by = NULL, sold_at = NULL WHERE id = ? AND block_id = ? AND checked_in_at IS NULL").bind(r.id, blockId);
    // The type is printed on the ticket, so it's kept; only a ticket made without one takes the type picked here.
    const ty = types.find((x) => x.id === Number(r.type_id)) ?? (live.length === 1 ? live[0] : null);
    return DB().prepare('UPDATE tickets SET buyer_name = ?, buyer_contact = ?, paid_by = ?, sold_at = COALESCE(sold_at, ?), price = CASE WHEN type_id IS NULL THEN ? ELSE COALESCE(price, (SELECT y.price FROM ticket_types y WHERE y.id = tickets.type_id)) END, type_id = COALESCE(type_id, ?) WHERE id = ? AND block_id = ?')
      .bind(r.name.trim().slice(0, 120), r.contact.trim().slice(0, 120), ['cash', 'check', 'card'].includes(r.paid_by) ? r.paid_by : 'cash', t, ty?.price ?? null, ty?.id ?? null, r.id, blockId);
  });
}
export async function saveBlockSales(blockId: number, rows: SaleRow[]) {
  const stmts = await blockSalesStmts(blockId, rows);
  if (stmts.length) await DB().batch(stmts);
}
/** A student's Sales: every block's rows saved together, in one batch (all or nothing). */
export async function saveSales(groups: { block: number; rows: SaleRow[] }[]) {
  const stmts = (await Promise.all(groups.map((g) => blockSalesStmts(g.block, g.rows)))).flat();
  if (stmts.length) await DB().batch(stmts);
}
/**
 * A student's Sales for an event (Bobbie, Dec 17, 2026; mockup "J Stump’s sales"), opened from any of their blocks:
 * every block they have for the event with its tickets, and the online orders credited to them (read only).
 * A block with no student is shown alone.
 */
export async function studentSales(blockId: number) {
  const b = await DB().prepare('SELECT b.*, s.name AS student, s.code AS student_code FROM ticket_blocks b LEFT JOIN students s ON s.id = b.student_id WHERE b.id = ?')
    .bind(blockId).first<{ id: number; event_id: number; student_id: number | null; student: string | null; student_code: string | null }>();
  if (!b) throw new Error('That block is gone.');
  const same = b.student_id ? 'b.event_id = ? AND b.student_id = ?' : 'b.id = ?';
  const args = b.student_id ? [b.event_id, b.student_id] : [b.id];
  const [{ results: blocks }, { results: tickets }] = await Promise.all([
    DB().prepare(`SELECT b.id, b.letter, b.first_no, b.last_no FROM ticket_blocks b WHERE ${same} ORDER BY b.first_no`).bind(...args).all<{ id: number; letter: string; first_no: number; last_no: number }>(),
    DB().prepare(`SELECT t.*, y.name AS type_name FROM tickets t JOIN ticket_blocks b ON b.id = t.block_id LEFT JOIN ticket_types y ON y.id = t.type_id WHERE ${same} ORDER BY t.no`)
      .bind(...args).all<Ticket & { type_name: string | null }>(),
  ]);
  const online: { order: number; name: string; contact: string; nos: string; mix: string; qty: number; amount: number }[] = [];
  if (b.student_id) {
    const { results } = await DB().prepare(`SELECT t.no, t.order_id, t.price, y.name AS type_name, o.name, o.email, o.phone FROM tickets t JOIN ticket_orders o ON o.id = t.order_id
      LEFT JOIN ticket_types y ON y.id = t.type_id WHERE t.event_id = ? AND t.seller_id = ? AND t.void = 0 ORDER BY o.paid_at, o.id, t.no`)
      .bind(b.event_id, b.student_id).all<{ no: number; order_id: number; price: number | null; type_name: string | null; name: string; email: string; phone: string }>();
    const by = new Map<number, typeof results>();
    for (const r of results) { const l = by.get(r.order_id) ?? []; l.push(r); by.set(r.order_id, l); }
    for (const [order, l] of by) online.push({ order, name: l[0].name, contact: l[0].phone || l[0].email, nos: ranges(l.map((r) => r.no)), mix: mix(l.map((r) => r.type_name), true), qty: l.length, amount: l.reduce((n, r) => n + (r.price ?? 0), 0) });
  }
  return {
    student: b.student_id ? { id: b.student_id, name: b.student, code: b.student_code } : null,
    blocks: blocks.map((x) => ({ ...x, tickets: tickets.filter((t) => t.block_id === x.id) })),
    online,
  };
}

/* ---------- students ---------- */
/** Envelope stickers: one per student with ticket blocks for this event, in the order of their first block. */
export async function stickerStudents(eventId: number) {
  const { results } = await DB().prepare(`SELECT s.id, s.name, s.code, MIN(b.first_no) AS first FROM ticket_blocks b JOIN students s ON s.id = b.student_id
    WHERE b.event_id = ? AND s.active = 1 GROUP BY s.id ORDER BY first`).bind(eventId).all<{ id: number; name: string; code: string }>();
  return results;
}
/** Published, upcoming events selling tickets online right now (for a student's sticker link), soonest first. */
export async function onSaleEvents() {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Indiana/Indianapolis' }).format(new Date());
  const { results } = await DB().prepare(`SELECT e.*, p.title AS page_title FROM events e LEFT JOIN pages p ON p.id = e.page_id
    WHERE e.published = 1 AND e.tix_on = 1 AND e.tix_online = 1 AND e.gb_url IS NOT NULL AND e.gb_url != '' AND e.date >= ?
    ORDER BY e.date, e.time`).bind(today).all<TicketEvent & { page_title: string | null }>();
  const withStatus = await Promise.all(results.map(async (e) => ({ ...e, sale: await onlineStatus(e) })));
  return withStatus.filter((e) => e.sale.open);
}
export async function listStudents(all = false) {
  const { results } = await DB().prepare(`SELECT s.*, (SELECT COUNT(*) FROM tickets t WHERE t.seller_id = s.id AND t.sold_at IS NOT NULL AND t.void = 0 AND substr(t.sold_at, 1, 4) = strftime('%Y','now')) AS sold
    FROM students s ${all ? '' : 'WHERE s.active = 1'} ORDER BY s.name COLLATE NOCASE`).all<Student & { sold: number }>();
  return results;
}
/** A student's name as it's saved: spaces tidied, at most 80 characters. */
const cleanName = (name: string) => name.replace(/\s+/g, ' ').trim().slice(0, 80);
const nameKey = (name: string) => cleanName(name).toLowerCase();
const and = (xs: string[]) => (xs.length < 2 ? xs.join('') : `${xs.slice(0, -1).join(', ')} and ${xs[xs.length - 1]}`);
/** Refuses names that are already on the students list (ignoring case and extra spaces), or listed twice in `names`
 *  (Bobbie, Dec 17, 2026). Removed (hidden) students don't count, so a name can come back. `except` is the student
 *  being renamed. Two students really can share a name: a middle initial tells them apart. */
export async function checkStudentNames(names: string[], except?: number) {
  const { results } = await DB().prepare('SELECT id, name FROM students WHERE active = 1').all<{ id: number; name: string }>();
  const have = new Map(results.filter((r) => r.id !== except).map((r) => [nameKey(r.name), r.name]));
  const seen = new Map<string, string>(), twice = new Set<string>(), already = new Set<string>();
  for (const n of names.map(cleanName).filter(Boolean)) {
    const k = nameKey(n);
    if (have.has(k)) already.add(have.get(k)!); // named as it's saved
    else if (seen.has(k)) twice.add(seen.get(k)!); // named as first typed
    else seen.set(k, n);
  }
  if (!already.size && !twice.size) return;
  const msg: string[] = [];
  if (already.size) msg.push(`${and([...already])} ${already.size === 1 ? 'is already a student' : 'are already students'}.`);
  if (twice.size) msg.push(`${and([...twice])} ${twice.size === 1 ? 'is' : 'are'} listed twice.`);
  msg.push(names.length > 1 ? 'Nobody was added. If they’re different people, add a middle initial.' : 'If they’re different people, add a middle initial.');
  throw new Error(msg.join(' '));
}
export async function addStudent(name: string) {
  name = cleanName(name);
  if (!name) throw new Error('Add the student’s name.');
  const code = await newStudentCode();
  const r = await DB().prepare('INSERT INTO students (name, code) VALUES (?,?)').bind(name, code).run();
  return { id: Number(r.meta.last_row_id), code };
}
export async function updateStudent(id: number, name: string) {
  name = cleanName(name);
  if (!name) throw new Error('Add the student’s name.');
  await checkStudentNames([name], id);
  await DB().prepare('UPDATE students SET name = ? WHERE id = ?').bind(name, id).run();
}
export async function newCodeFor(id: number) {
  const code = await newStudentCode();
  await DB().prepare('UPDATE students SET code = ? WHERE id = ?').bind(code, id).run();
  return code;
}
/** Students with tickets, blocks or orders are kept (hidden) for the records; others are deleted. */
export async function removeStudent(id: number) {
  // Credited anywhere (tickets, blocks, or an online order, paid or not): kept for the records, hidden.
  const used = await DB().prepare('SELECT 1 FROM tickets WHERE seller_id = ? UNION SELECT 1 FROM ticket_blocks WHERE student_id = ? UNION SELECT 1 FROM ticket_orders WHERE seller_id = ? LIMIT 1').bind(id, id, id).first();
  if (used) await DB().prepare('UPDATE students SET active = 0 WHERE id = ?').bind(id).run();
  else await DB().prepare('DELETE FROM students WHERE id = ?').bind(id).run();
}
/** A seller code typed or linked by a visitor: wrong codes are counted, and lookups pause after too many (see ratelimit.ts). */
export async function guardedStudentByCode(code: string, req: Request) {
  const ip = clientIp(req);
  if ((await overLimit('RL_GUESS', ip)) || (await guessingPaused('seller', ip))) return { student: null, paused: true };
  const student = await studentByCode(code);
  if (!student && String(code ?? '').replace(/\D/g, '')) await noteWrongGuess('seller', ip);
  return { student, paused: false };
}
export async function studentByCode(code: string) {
  const c = String(code ?? '').replace(/\D/g, '');
  if (c.length !== 6) return null;
  return DB().prepare('SELECT * FROM students WHERE code = ? AND active = 1').bind(c).first<Student>();
}


/* ---------- online orders (GiveButter) ---------- */
/** The ticket counts from a form or link: q<type id>=<count>, only types sold online. */
export function pickQty(get: (k: string) => string | null, priced: TicketType[]) {
  const out: Record<number, number> = {};
  for (const t of priced) out[t.id] = Math.max(0, Math.min(20, Math.round(Number(get(`q${t.id}`)) || 0)));
  return out;
}
/** The most a buyer can add as a donation at checkout, in cents ($5,000). */
export const MAX_DONATION = 500000;
/** A donation typed by the buyer ("10", "$10.50", "1,000") in cents: 0 when blank; null when it isn't a usable amount. */
export function parseDonation(v: unknown): number | null {
  const s = String(v ?? '').replace(/[$,\s]/g, '');
  if (!s) return 0;
  if (!/^\d+(\.\d{1,2})?$/.test(s)) return null;
  const c = Math.round(Number(s) * 100);
  return c <= MAX_DONATION ? c : null;
}
/** Tickets still owed on an order after a short payment, and what they cost (Bobbie, Dec 17, 2026). */
export const shortOf = (o: Pick<Order, 'short'>) => {
  const items = parseItems({ items: o.short ?? '' });
  return { items, qty: items.reduce((n, i) => n + i.q, 0), amount: items.reduce((n, i) => n + i.q * i.p, 0) };
};
/** `want` minus `got`, by type and price: the tickets a payment didn't cover. */
export function minusItems(want: Item[], got: Item[]) {
  const left = got.map((g) => ({ ...g }));
  const out: Item[] = [];
  for (const w of want) {
    let q = w.q;
    for (const g of left) if (g.t === w.t && g.p === w.p && g.q > 0 && q > 0) { const k = Math.min(g.q, q); g.q -= k; q -= k; }
    if (q > 0) out.push({ ...w, q });
  }
  return out;
}
/** `a` plus `b`, merged by type and price. */
export function plusItems(a: Item[], b: Item[]) {
  const out = a.map((x) => ({ ...x }));
  for (const y of b) { const o = out.find((x) => x.t === y.t && x.p === y.p); if (o) o.q += y.q; else out.push({ ...y }); }
  return out;
}
/** What an order gives on top of its tickets (an additional donation, or more than the tickets cost). */
export const donationOf = (o: Pick<Order, 'items' | 'amount'>) => {
  const items = parseItems(o);
  return items.length ? Math.max(0, o.amount - items.reduce((n, i) => n + i.q * i.p, 0)) : 0;
};
export async function createOrder(eventId: number, o: { name: string; email: string; phone: string; qty: Record<number, number>; seller?: string; donation?: number }) {
  const e = await getTicketEvent(eventId);
  if (!e) throw new Error('Event not found.');
  const st = await onlineStatus(e);
  if (!st.open) throw new Error(st.soldOut ? 'Sorry, this event is sold out.' : 'Online ticket sales are closed for this event.');
  const name = o.name.trim().slice(0, 120), email = o.email.trim().toLowerCase().slice(0, 160), phone = o.phone.trim().slice(0, 40);
  const items: Item[] = st.priced.map((t) => ({ t: t.id, q: Math.max(0, Math.round(Number(o.qty[t.id] ?? 0))), p: t.price })).filter((i) => i.q > 0);
  // The order's amount is the tickets plus any additional donation (Bobbie, Dec 17, 2026); donationOf() gets it back.
  const donation = o.donation ?? 0;
  if (!(Number.isInteger(donation) && donation >= 0 && donation <= MAX_DONATION)) throw new Error('Check the donation amount (up to $5,000), or leave it blank.');
  const qty = items.reduce((n, i) => n + i.q, 0), amount = items.reduce((n, i) => n + i.q * i.p, 0) + donation;
  if (!name) throw new Error('Add your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Check your email address. Your tickets are sent there.');
  if (!(qty >= 1 && qty <= 20)) throw new Error('Pick 1 to 20 tickets.');
  if (st.left !== null && qty > st.left) throw new Error(`Only ${st.left} tickets are left.`);
  const seller = o.seller ? await studentByCode(o.seller) : null;
  // One waiting order per buyer per event (Bobbie, Dec 17, 2026): if this email already has an unpaid order for the
  // event (from any device), it becomes this order (new tickets, amount, name, phone; the seller stays if none is given
  // now) and keeps its token, so a payment for the older version still finds it and gets the tickets the money covers.
  const prev = await DB().prepare("SELECT id, token FROM ticket_orders WHERE event_id = ? AND email = ? AND status = 'pending' AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.order_id = ticket_orders.id) ORDER BY created_at DESC, id DESC LIMIT 1")
    .bind(eventId, email).first<{ id: number; token: string }>();
  if (prev) {
    const r = await DB().prepare("UPDATE ticket_orders SET name = ?, phone = ?, qty = ?, amount = ?, seller_id = COALESCE(?, seller_id), items = ?, created_at = datetime('now') WHERE id = ? AND status = 'pending'")
      .bind(name, phone, qty, amount, seller?.id ?? null, JSON.stringify(items), prev.id).run();
    if (r.meta.changes) return { token: prev.token, gbUrl: payUrl(e.gb_url!, prev.token, amount), reused: true };
  }
  const token = crypto.randomUUID().replace(/-/g, '');
  await DB().prepare('INSERT INTO ticket_orders (event_id, token, name, email, phone, qty, amount, seller_id, items) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(eventId, token, name, email, phone, qty, amount, seller?.id ?? null, JSON.stringify(items)).run();
  return { token, gbUrl: payUrl(e.gb_url!, token, amount), reused: false };
}
/** The GiveButter donation link for one order: the amount is filled in, and the order token rides along as utm_content
 *  (GiveButter passes UTM values back in the webhook, which is how the payment finds its order). */
export function payUrl(gbUrl: string, token: string, cents: number) {
  const u = new URL(gbUrl);
  u.searchParams.set('amount', (cents / 100).toFixed(cents % 100 ? 2 : 0));
  u.searchParams.set('frequency', 'once');
  u.searchParams.set('utm_source', 'warsawbands');
  u.searchParams.set('utm_medium', 'tickets');
  u.searchParams.set('utm_content', token);
  return u.toString();
}
export async function getOrder(token: string) {
  return DB().prepare('SELECT * FROM ticket_orders WHERE token = ?').bind(token).first<Order>();
}
export async function orderTickets(orderId: number) {
  const { results } = await DB().prepare('SELECT t.*, y.name AS type_name FROM tickets t LEFT JOIN ticket_types y ON y.id = t.type_id WHERE t.order_id = ? ORDER BY t.no').bind(orderId).all<Ticket & { type_name: string | null }>();
  return results;
}
/** Mark an order paid and issue its tickets (once). */
export async function fulfillOrder(orderId: number, gbTid: string | null) {
  const o = await DB().prepare('SELECT * FROM ticket_orders WHERE id = ?').bind(orderId).first<Order>();
  if (!o || o.status !== 'pending') return o;
  const t = nowSql();
  const items = parseItems(o);
  const each = (items.length ? items : [{ t: 0, q: o.qty, p: o.qty ? Math.round(o.amount / o.qty) : 0 }]).flatMap((it) => Array<Item>(it.q).fill(it));
  // One batch = one transaction, so it all happens or none of it does, and webhooks arriving together take turns:
  // - pending → paid, then each ticket is numbered inside the database (highest number + 1) as it goes in, so two
  //   orders paid at the same moment never get the same numbers;
  // - each insert only runs while the order has fewer tickets than it should, so a second delivery of the same
  //   payment adds nothing;
  // - if anything fails, the order stays pending and GiveButter's retry issues the tickets.
  const batch = () => [
    DB().prepare("UPDATE ticket_orders SET status = 'paid', paid_at = ?, gb_tid = COALESCE(?, gb_tid) WHERE id = ? AND status = 'pending'").bind(t, gbTid, orderId),
    ...each.map((it, i) => DB().prepare(`INSERT INTO tickets (event_id, no, code, order_id, seller_id, buyer_name, buyer_contact, paid_by, sold_at, issued_at, type_id, price)
        SELECT ?, (SELECT COALESCE(MAX(no), 0) + 1 FROM tickets WHERE event_id = ?), ?, ?, ?, ?, ?, 'card', ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM tickets WHERE order_id = ?) < ?`)
      .bind(o.event_id, o.event_id, randomCode(), o.id, o.seller_id, o.name, o.phone || o.email, t, t, it.t || null, it.p, o.id, i + 1)),
  ];
  // A clash on a random ticket code (very unlikely): fresh codes, try again. Anything else fails the webhook, to be retried.
  for (let attempt = 1; ; attempt++) {
    try {
      const [flip] = await DB().batch(batch());
      // `issued`: this call is the one that marked it paid (so it alone sends the tickets email).
      return { ...o, status: 'paid' as const, paid_at: t, issued: (flip.meta.changes ?? 0) > 0 };
    } catch (err) { if (attempt >= 3 || !/UNIQUE[^]*tickets\.code/i.test(String(err))) throw err; }
  }
}
/**
 * A second payment for an order that was paid short (same order token): issues the tickets it covers from the ones
 * still owed, adds the money to the order, and keeps what's still owed (Bobbie, Dec 17, 2026). One batch: the order
 * changes only if this GiveButter payment isn't recorded yet, and each ticket insert only runs while the order has
 * fewer tickets than it should, so a repeated delivery adds nothing. Returns how many tickets it issued.
 */
export async function topUpOrder(orderId: number, gbTid: string, paid: number) {
  const o = await DB().prepare('SELECT * FROM ticket_orders WHERE id = ?').bind(orderId).first<Order>();
  if (!o || o.status !== 'paid') return { status: 'not paid' as const, issued: 0 };
  const owed = shortOf(o).items;
  if (!owed.length) return { status: 'nothing owed' as const, issued: 0 };
  const add = coverItems(owed, paid);
  const still = minusItems(owed, add);
  const have = (await DB().prepare('SELECT COUNT(*) AS n FROM tickets WHERE order_id = ?').bind(o.id).first<{ n: number }>())?.n ?? 0;
  const each = add.flatMap((it) => Array<Item>(it.q).fill(it));
  const t = nowSql();
  const notYet = 'NOT EXISTS (SELECT 1 FROM ticket_gb_ids WHERE gb_id = ?) AND COALESCE(gb_tid, \'\') != ?';
  const batch = () => [
    DB().prepare(`UPDATE ticket_orders SET amount = amount + ?, qty = qty + ?, items = ?, short = ? WHERE id = ? AND ${notYet}`)
      .bind(paid, each.length, JSON.stringify(plusItems(parseItems(o), add)), still.length ? JSON.stringify(still) : null, o.id, gbTid, gbTid),
    ...each.map((it, i) => DB().prepare(`INSERT INTO tickets (event_id, no, code, order_id, seller_id, buyer_name, buyer_contact, paid_by, sold_at, issued_at, type_id, price)
        SELECT ?, (SELECT COALESCE(MAX(no), 0) + 1 FROM tickets WHERE event_id = ?), ?, ?, ?, ?, ?, 'card', ?, ?, ?, ?
        WHERE (SELECT COUNT(*) FROM tickets WHERE order_id = ?) < ?`)
      .bind(o.event_id, o.event_id, randomCode(), o.id, o.seller_id, o.name, o.phone || o.email, t, t, it.t || null, it.p, o.id, have + i + 1)),
    DB().prepare('INSERT OR IGNORE INTO ticket_gb_ids (gb_id, order_id) VALUES (?, ?)').bind(gbTid, o.id),
  ];
  for (let attempt = 1; ; attempt++) {
    try {
      const [upd] = await DB().batch(batch());
      if (!(upd.meta.changes ?? 0)) return { status: 'already' as const, issued: 0 };
      return { status: 'ok' as const, issued: each.length };
    } catch (err) { if (attempt >= 3 || !/UNIQUE[^]*tickets\.code/i.test(String(err))) throw err; }
  }
}
/** Remember GiveButter ids that point at an order (the payment and its sub-transactions), for refunds. */
export async function linkGbIds(orderId: number, ids: string[]) {
  const list = [...new Set(ids.map(String).filter(Boolean))];
  if (list.length) await DB().batch(list.map((id) => DB().prepare('INSERT OR IGNORE INTO ticket_gb_ids (gb_id, order_id) VALUES (?, ?)').bind(id, orderId)));
}
/**
 * A GiveButter refund. Recorded once per refund id. A full refund (or one with no amount) voids every ticket on the order;
 * a partial one voids only the tickets the money no longer covers, unused tickets first, highest numbers first.
 */
export async function refundOrder(gbIds: string[], refundId: string, cents: number | null) {
  const ids = [...new Set(gbIds.map(String).filter(Boolean))];
  if (!ids.length) return { status: 'no transaction id' as const };
  const q = ids.map(() => '?').join(',');
  const o = await DB().prepare(`SELECT * FROM ticket_orders WHERE gb_tid IN (${q}) OR id IN (SELECT order_id FROM ticket_gb_ids WHERE gb_id IN (${q})) LIMIT 1`)
    .bind(...ids, ...ids).first<Order>();
  if (!o) return { status: 'no order' as const };
  const rid = refundId || `full:${ids[0]}`;
  const amt = cents && cents > 0 ? cents : Math.max(0, o.amount - o.refunded) || o.amount;
  const ins = await DB().prepare('INSERT OR IGNORE INTO ticket_refunds (gb_id, order_id, amount) VALUES (?, ?, ?)').bind(rid, o.id, amt).run();
  if (!ins.meta.changes) return { status: 'already' as const };

  const refunded = o.refunded + amt;
  // Tickets already used at the door are kept first, then the lowest numbers, as long as the money left covers them.
  const live = (await DB().prepare('SELECT id, price FROM tickets WHERE order_id = ? AND void = 0 ORDER BY (checked_in_at IS NULL), no').bind(o.id).all<{ id: number; price: number | null }>()).results;
  const each = (t: { price: number | null }) => t.price ?? (o.qty ? Math.round(o.amount / o.qty) : 0);
  let remaining = o.amount - refunded;
  const kept: number[] = [];
  if (cents && remaining > 0) for (const t of live) if (each(t) > 0 && each(t) <= remaining) { remaining -= each(t); kept.push(t.id); }
  const keep = kept.length;
  const drop = live.filter((t) => !kept.includes(t.id));
  await DB().batch([
    DB().prepare('UPDATE ticket_orders SET refunded = ?, status = ? WHERE id = ?').bind(refunded, keep ? 'paid' : 'refunded', o.id),
    DB().prepare('UPDATE ticket_refunds SET voided = ? WHERE gb_id = ?').bind(drop.length, rid),
    ...drop.map((t) => DB().prepare('UPDATE tickets SET void = 1 WHERE id = ?').bind(t.id)),
  ]);
  return { status: 'ok' as const, voided: drop.length, kept: keep };
}

/* ---------- the door ---------- */
export interface DoorTicket { code: string; no: number; name: string; seller: string; source: 'online' | 'block'; block: string | null; sold: boolean; issued: string; in: string | null; void: boolean; part: string; type: string }
/** Everything the scanner needs, small enough to keep on the phone. */
export async function doorList(eventId: number): Promise<DoorTicket[]> {
  const { results } = await DB().prepare(`SELECT t.*, s.name AS seller_name, b.letter, o.qty AS oq, y.name AS type_name,
      (SELECT COUNT(*) FROM tickets t2 WHERE t2.order_id = t.order_id AND t2.no <= t.no) AS oi
    FROM tickets t LEFT JOIN students s ON s.id = t.seller_id LEFT JOIN ticket_blocks b ON b.id = t.block_id LEFT JOIN ticket_orders o ON o.id = t.order_id
      LEFT JOIN ticket_types y ON y.id = t.type_id
    WHERE t.event_id = ? ORDER BY t.no`).bind(eventId).all<Ticket & { seller_name: string | null; letter: string | null; oq: number | null; oi: number; type_name: string | null }>();
  return results.map((t) => ({
    code: t.code, no: t.no, name: t.buyer_name, seller: t.seller_name ?? '', source: t.order_id ? 'online' : 'block', block: t.letter,
    sold: !!t.sold_at, issued: t.issued_at, in: t.checked_in_at, void: !!t.void, part: t.order_id && t.oq ? `Ticket ${t.oi} of ${t.oq}` : '', type: t.type_name ?? '',
  }));
}
/** At the door: the kind of a paper ticket that was sold but never recorded (the volunteer reads the box ticked on it). */
export async function setTypeAtDoor(eventId: number, code: string, typeId: number) {
  const ty = (await listTypes(eventId)).find((t) => t.id === Number(typeId));
  if (!ty) throw new Error('That ticket type is gone.');
  const r = await DB().prepare('UPDATE tickets SET type_id = ?, price = ?, sold_at = COALESCE(sold_at, ?) WHERE event_id = ? AND code = ? AND order_id IS NULL AND type_id IS NULL AND void = 0')
    .bind(ty.id, ty.price, nowSql(), eventId, cleanCode(code)).run();
  return (r.meta.changes ?? 0) > 0;
}
export type CheckIn = { status: 'admitted' | 'already' | 'void' | 'invalid'; ticket?: DoorTicket; at?: string };
export async function checkIn(eventId: number, code: string, opts: { force?: boolean; at?: string } = {}): Promise<CheckIn> {
  const c = cleanCode(code);
  const t = await DB().prepare('SELECT id, checked_in_at, void FROM tickets WHERE event_id = ? AND code = ?').bind(eventId, c).first<{ id: number; checked_in_at: string | null; void: number }>();
  if (!t) return { status: 'invalid' };
  const one = async () => (await doorList(eventId)).find((x) => x.code === c);
  if (t.void) return { status: 'void', ticket: await one() };
  if (t.checked_in_at && !opts.force) return { status: 'already', at: t.checked_in_at, ticket: await one() };
  await DB().prepare('UPDATE tickets SET checked_in_at = ? WHERE id = ?').bind(opts.at || nowSql(), t.id).run();
  return { status: 'admitted', ticket: await one() };
}

/* ---------- editor view ---------- */
export async function ticketSummary(eventId: number) {
  const q = (sql: string) => DB().prepare(sql).bind(eventId).first<{ n: number; c?: number }>();
  const [sold, online, credited, byStudents, out, inn, orders] = await Promise.all([
    q('SELECT COUNT(*) AS n FROM tickets WHERE event_id = ? AND void = 0 AND sold_at IS NOT NULL'),
    q("SELECT COUNT(*) AS n FROM tickets WHERE event_id = ? AND void = 0 AND order_id IS NOT NULL"),
    q("SELECT COUNT(*) AS n FROM tickets WHERE event_id = ? AND void = 0 AND order_id IS NOT NULL AND seller_id IS NOT NULL"),
    q('SELECT COUNT(*) AS n FROM tickets WHERE event_id = ? AND void = 0 AND block_id IS NOT NULL AND sold_at IS NOT NULL'),
    q('SELECT COUNT(*) AS n FROM tickets WHERE event_id = ? AND void = 0 AND block_id IS NOT NULL AND sold_at IS NULL'),
    q('SELECT COUNT(*) AS n FROM tickets WHERE event_id = ? AND void = 0 AND checked_in_at IS NOT NULL'),
    q("SELECT COUNT(*) AS n FROM ticket_orders WHERE event_id = ? AND status != 'pending'"),
  ]);
  const blocksN = (await q('SELECT COUNT(*) AS n FROM ticket_blocks WHERE event_id = ?'))?.n ?? 0;
  const money_ = (await DB().prepare('SELECT COALESCE(SUM(price), 0) AS raised, COALESCE(SUM(CASE WHEN order_id IS NOT NULL THEN price END), 0) AS card FROM tickets WHERE event_id = ? AND void = 0 AND sold_at IS NOT NULL').bind(eventId).first<{ raised: number; card: number }>())!;
  const { results: byType } = await DB().prepare(`SELECT y.name, COUNT(*) AS n FROM tickets t JOIN ticket_types y ON y.id = t.type_id
    WHERE t.event_id = ? AND t.void = 0 AND t.sold_at IS NOT NULL GROUP BY y.id ORDER BY y.sort, y.id`).bind(eventId).all<{ name: string; n: number }>();
  return { raised: money_.raised, byCard: money_.card, byType: byType.length > 1 ? byType.map((r) => `${r.n} ${r.name}`).join(' · ') : '', sold: sold?.n ?? 0, online: online?.n ?? 0, credited: credited?.n ?? 0, byStudents: byStudents?.n ?? 0, out: out?.n ?? 0, checkedIn: inn?.n ?? 0, orders: orders?.n ?? 0, blocks: blocksN, issued: await issuedCount(eventId) };
}
export async function listBlocks(eventId: number) {
  const { results } = await DB().prepare(`SELECT b.*, s.name AS student, s.code AS student_code,
      (SELECT COUNT(*) FROM tickets t WHERE t.block_id = b.id AND t.void = 0) AS total,
      (SELECT COUNT(*) FROM tickets t WHERE t.block_id = b.id AND t.void = 0 AND t.sold_at IS NOT NULL) AS sold,
      (SELECT COUNT(*) FROM tickets t WHERE t.block_id = b.id AND t.void = 0 AND t.sold_at IS NOT NULL AND t.buyer_name != '') AS buyers,
      (SELECT COUNT(*) FROM ticket_blocks b2 WHERE b2.event_id = b.event_id AND b2.student_id = b.student_id AND b2.id <= b.id) AS nth
    FROM ticket_blocks b LEFT JOIN students s ON s.id = b.student_id WHERE b.event_id = ? ORDER BY b.id`).bind(eventId).all<Block & { student: string | null; student_code: string | null; total: number; sold: number; buyers: number; nth: number }>();
  // What each block was printed with, by type, and how many of each are sold.
  const { results: k } = await DB().prepare(`SELECT t.block_id AS b, y.name, COUNT(*) AS total, SUM(t.sold_at IS NOT NULL) AS sold FROM tickets t
      JOIN ticket_types y ON y.id = t.type_id WHERE t.event_id = ? AND t.void = 0 AND t.block_id IS NOT NULL GROUP BY t.block_id, y.id ORDER BY y.sort, y.id`)
    .bind(eventId).all<{ b: number; name: string; total: number; sold: number }>();
  return results.map((b) => {
    const kinds = k.filter((x) => x.b === b.id).map(({ name, total, sold }) => ({ name, total, sold }));
    return { ...b, kinds, mix: kinds.map((x) => `${x.total} ${x.name}`).join(' · ') };
  });
}
/** "18 Adult · 7 Child" per block or per order (sold tickets), only for events that use more than one type. */
async function mixBy(eventId: number, col: 'block_id' | 'order_id') {
  const { results } = await DB().prepare(`SELECT t.${col} AS g, y.name FROM tickets t JOIN ticket_types y ON y.id = t.type_id
    WHERE t.event_id = ? AND t.void = 0 AND t.sold_at IS NOT NULL AND t.${col} IS NOT NULL ORDER BY y.sort, y.id`).bind(eventId).all<{ g: number; name: string }>();
  const several = new Set(results.map((r) => r.name)).size > 1;
  const out = new Map<number, string>();
  if (!several) return out;
  for (const g of new Set(results.map((r) => r.g))) out.set(g, mix(results.filter((r) => r.g === g).map((r) => r.name), true));
  return out;
}
/** Online orders still waiting for GiveButter to confirm the payment (Bobbie, Dec 17, 2026: editors see them, so they
 *  can contact the buyer if a payment never comes through). Newest first; `ordered` is "1 × Adult · 2 × Child". */
/** Delete an online order that's still waiting for payment (Bobbie, Dec 17, 2026). Only a pending order with no
 *  tickets; anything else is refused and nothing changes. */
export async function deletePendingOrder(orderId: number) {
  const r = await DB().prepare("DELETE FROM ticket_orders WHERE id = ? AND status = 'pending' AND NOT EXISTS (SELECT 1 FROM tickets t WHERE t.order_id = ticket_orders.id)")
    .bind(orderId).run();
  if (!r.meta.changes) throw new Error('Only an order still waiting for payment can be deleted.');
}
/**
 * Fit a waiting order to the money paid, before `fulfillOrder` issues it: the tickets the money covers (dearest first,
 * never more than ordered, nor than `maxQty` if GiveButter gave a count); the rest are kept as owed (`short`) so the
 * buyer can pay the rest. Returns how many tickets it covers, or 0 if the money doesn't cover one (nothing changes then).
 * Used by the GiveButter webhook and by an editor's Mark paid.
 */
export async function fitPayment(o: Pick<Order, 'id' | 'qty' | 'amount' | 'items'>, paid: number, maxQty = 0) {
  const want = parseItems(o);
  if (!want.length) return o.qty; // an old order without items: as ordered
  const items = coverItems(want, paid, maxQty);
  const n = items.reduce((k, i) => k + i.q, 0);
  if (!n) return 0;
  if (n !== o.qty || paid !== o.amount) {
    // Tickets the money didn't cover are kept as owed, so the buyer can pay the rest (Bobbie, Dec 17, 2026).
    const owed = minusItems(want, items);
    await DB().prepare("UPDATE ticket_orders SET qty = ?, amount = ?, items = ?, short = ? WHERE id = ? AND status = 'pending'")
      .bind(n, paid, JSON.stringify(items), owed.length ? JSON.stringify(owed) : null, o.id).run();
  }
  return n;
}
/** A GiveButter id already on an order (as its payment, or linked to it)? */
export async function gbIdUsed(ids: string[]) {
  const list = [...new Set(ids.map(String).filter(Boolean))].slice(0, 40);
  if (!list.length) return null;
  const q = list.map(() => '?').join(',');
  return (await DB().prepare(`SELECT id FROM ticket_orders WHERE gb_tid IN (${q}) UNION SELECT order_id FROM ticket_gb_ids WHERE gb_id IN (${q}) LIMIT 1`)
    .bind(...list, ...list).first<{ id: number }>())?.id ?? null;
}
/**
 * An editor marks a waiting order paid, for a payment GiveButter took but the site never heard about (Bobbie, Dec 17,
 * 2026). The same as the webhook would do: the money covers what it covers (the rest owed, with "Pay the rest"), the
 * tickets are issued once, and the GiveButter transaction ID is kept on the order, so a late webhook for the same
 * payment adds nothing and a GiveButter refund still finds it. Anything refused changes nothing.
 */
export async function markOrderPaid(eventId: number, orderId: number, gbId: unknown, paid: number) {
  const id = String(gbId ?? '').trim().replace(/^#/, '');
  if (!/^[A-Za-z0-9_-]{4,64}$/.test(id)) throw new Error('Type the GiveButter transaction ID (letters and numbers, from the payment in GiveButter).');
  if (!Number.isInteger(paid) || paid <= 0 || paid > 1_000_000) throw new Error('Type the amount they paid.');
  const o = await DB().prepare('SELECT * FROM ticket_orders WHERE id = ? AND event_id = ?').bind(orderId, eventId).first<Order>();
  if (!o) throw new Error('That order is gone.');
  if (o.status !== 'pending') throw new Error('That order is already paid.');
  if (await gbIdUsed([id])) throw new Error('That GiveButter transaction is already recorded on an order.');
  const n = await fitPayment(o, paid);
  if (!n) throw new Error(`${paid / 100 % 1 ? `$${(paid / 100).toFixed(2)}` : `$${paid / 100}`} doesn’t cover a ticket on this order.`);
  const r = await fulfillOrder(o.id, id);
  if (!r || !('issued' in r) || !r.issued) throw new Error('That order is already paid.');
  await linkGbIds(o.id, [id]);
  const after = await DB().prepare('SELECT short FROM ticket_orders WHERE id = ?').bind(o.id).first<Pick<Order, 'short'>>();
  return { token: o.token, email: o.email, issued: n, short: shortOf(after ?? { short: null }).qty };
}
/**
 * Credit an online order to a student after the sale, or change or remove who it's credited to (Bobbie, Dec 17, 2026).
 * The order and every ticket on it change together (one batch). Only a student on the list (not hidden); a refused
 * request changes nothing.
 */
export async function creditOrder(eventId: number, orderId: number, studentId: number | null) {
  const o = await DB().prepare('SELECT id FROM ticket_orders WHERE id = ? AND event_id = ?').bind(orderId, eventId).first<{ id: number }>();
  if (!o) throw new Error('That order is gone.');
  if (studentId !== null) {
    const st = await DB().prepare('SELECT id FROM students WHERE id = ? AND active = 1').bind(studentId).first();
    if (!st) throw new Error('That student isn’t on the students list.');
  }
  await DB().batch([
    DB().prepare('UPDATE ticket_orders SET seller_id = ? WHERE id = ? AND event_id = ?').bind(studentId, orderId, eventId),
    DB().prepare('UPDATE tickets SET seller_id = ? WHERE order_id = ? AND event_id = ?').bind(studentId, orderId, eventId),
  ]);
}
export async function listPendingOrders(eventId: number) {
  const [{ results }, types] = await Promise.all([
    DB().prepare(`SELECT o.*, s.name AS seller FROM ticket_orders o LEFT JOIN students s ON s.id = o.seller_id
      WHERE o.event_id = ? AND o.status = 'pending' ORDER BY o.created_at DESC, o.id DESC`).bind(eventId).all<Order & { seller: string | null }>(),
    listTypes(eventId, true),
  ]);
  const name = new Map(types.map((t) => [t.id, t.name]));
  return results.map((o) => ({ ...o, ordered: parseItems(o).map((i) => `${i.q} × ${name.get(i.t) ?? 'ticket'}`).join(' · ') || `${o.qty} × ticket` }));
}
export async function listOrders(eventId: number, limit?: number) {
  const { results } = await DB().prepare(`SELECT o.*, s.name AS seller, (SELECT GROUP_CONCAT(no) FROM tickets t WHERE t.order_id = o.id) AS nos
    FROM ticket_orders o LEFT JOIN students s ON s.id = o.seller_id WHERE o.event_id = ? AND o.status != 'pending' ORDER BY o.paid_at DESC, o.id DESC ${limit ? `LIMIT ${Number(limit)}` : ''}`)
    .bind(eventId).all<Order & { seller: string | null; nos: string | null }>();
  const m = await mixBy(eventId, 'order_id');
  return results.map((o) => ({ ...o, mix: m.get(o.id) ?? '' }));
}
export async function listAllTickets(eventId: number) {
  const { results } = await DB().prepare(`SELECT t.*, s.name AS seller, b.letter, y.name AS type_name FROM tickets t LEFT JOIN students s ON s.id = t.seller_id
      LEFT JOIN ticket_blocks b ON b.id = t.block_id LEFT JOIN ticket_types y ON y.id = t.type_id WHERE t.event_id = ? ORDER BY t.no`)
    .bind(eventId).all<Ticket & { seller: string | null; letter: string | null; type_name: string | null }>();
  return results;
}
/** Every block ticket of an event in one query (the print page: one query per block was 112 queries), by block. */
export async function eventBlockTickets(eventId: number) {
  const { results } = await DB().prepare('SELECT t.*, y.name AS type_name FROM tickets t LEFT JOIN ticket_types y ON y.id = t.type_id WHERE t.event_id = ? AND t.block_id IS NOT NULL ORDER BY t.no').bind(eventId).all<Ticket & { type_name: string | null }>();
  const by = new Map<number, typeof results>();
  for (const t of results) { const l = by.get(t.block_id!) ?? []; l.push(t); by.set(t.block_id!, l); }
  return by;
}
export async function blockTickets(blockId: number) {
  const { results } = await DB().prepare('SELECT t.*, y.name AS type_name FROM tickets t LEFT JOIN ticket_types y ON y.id = t.type_id WHERE t.block_id = ? ORDER BY t.no').bind(blockId).all<Ticket & { type_name: string | null }>();
  return results;
}

