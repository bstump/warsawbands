/**
 * Ticket sales (mockups: design canvas page "Tickets").
 * - Editors make numbered ticket blocks for students; each ticket has its own code + QR code.
 * - Students (6-digit seller code, no account) record who bought their paper tickets at /sell.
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
  tix_name: string | null; tix_note: string | null; gb_url: string | null; gb_code: string | null;
}
export interface Student { id: number; name: string; info: string; code: string; active: number; created_at: string }
export interface Block { id: number; event_id: number; letter: string; student_id: number | null; first_no: number; last_no: number; printed_at: string | null; created_at: string }
export interface Ticket {
  id: number; event_id: number; no: number; code: string; block_id: number | null; order_id: number | null; seller_id: number | null;
  buyer_name: string; buyer_contact: string; paid_by: string | null; sold_at: string | null; issued_at: string; checked_in_at: string | null; void: number;
  type_id: number | null; price: number | null;
}
export interface TicketType { id: number; event_id: number; name: string; note: string; price: number; sort: number; active: number }
/** An order's tickets by type: t = type id, q = how many, p = cents each. */
export type Item = { t: number; q: number; p: number };
export interface Order {
  id: number; event_id: number; token: string; name: string; email: string; phone: string; qty: number; amount: number;
  seller_id: number | null; status: 'pending' | 'paid' | 'refunded'; gb_tid: string | null; created_at: string; paid_at: string | null; refunded: number; items: string;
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
  return `<svg width="${px}" height="${px}" viewBox="0 0 ${size} ${size}" role="img" aria-label="Ticket QR code" shape-rendering="crispEdges" style="display:block;background:#fff"><path d="${d}" fill="#111"/></svg>`;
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
export interface TicketSettings { tix_on: boolean; tix_limit: number | null; tix_online: boolean; tix_close: string | null; tix_note: string; gb_url: string }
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
    : st.soldOut ? 'All tickets are taken, so online sales are closed.'
    : st.closed ? 'The online sales close time has passed.' : 'Online sales are closed.';
  return { open: false, text: `The Buy tickets box isn’t showing: ${why}` };
}
export async function saveTicketSettings(eventId: number, s: Partial<TicketSettings>) {
  const cur = await getTicketEvent(eventId);
  if (!cur) throw new Error('Event not found.');
  const v = {
    tix_on: s.tix_on === undefined ? cur.tix_on : s.tix_on ? 1 : 0,
    tix_limit: s.tix_limit === undefined ? cur.tix_limit : s.tix_limit ? Math.max(1, Math.round(Number(s.tix_limit))) : null,
    tix_online: s.tix_online === undefined ? cur.tix_online : s.tix_online ? 1 : 0,
    tix_close: s.tix_close === undefined ? cur.tix_close : s.tix_close || null,
    tix_note: s.tix_note === undefined ? cur.tix_note : String(s.tix_note).trim().slice(0, 120) || null,
    gb_url: s.gb_url === undefined ? cur.gb_url : String(s.gb_url).trim() || null,
  };
  if (s.gb_url !== undefined) v.gb_url = cleanGbUrl(v.gb_url);
  const gb_code = v.gb_url ? (new URL(v.gb_url).pathname.replace(/\/+$/, '').split('/').pop() || null) : null;
  if (v.tix_limit !== null) {
    const used = await issuedCount(eventId);
    if (v.tix_limit < used) throw new Error(`${used} tickets are already made, so the limit can’t be lower than that.`);
  }
  await DB().prepare(`UPDATE events SET tix_on=?, tix_limit=?, tix_online=?, tix_close=?, tix_note=?, gb_url=?, gb_code=? WHERE id=?`)
    .bind(v.tix_on, v.tix_limit, v.tix_online, v.tix_close, v.tix_note, v.gb_url, gb_code, eventId).run();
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
/** Save the whole list of types from the editor (in order). Types left out are deleted, or hidden if tickets use them. */
export async function saveTypes(eventId: number, rows: { id?: number | null; name: string; note?: string; price: number }[]) {
  if (!rows.length) throw new Error('Keep at least one ticket type.');
  if (rows.length > MAX_TYPES) throw new Error(`Up to ${MAX_TYPES} ticket types fit on a printed ticket.`);
  const clean = rows.map((r) => {
    const name = String(r.name ?? '').trim().slice(0, 40), note = String(r.note ?? '').trim().slice(0, 60);
    const price = Math.round(Number(r.price));
    if (!name) throw new Error('Give each ticket type a name.');
    if (!Number.isFinite(price) || price < 0 || price > 100000) throw new Error(`Use a price like 12.00 for ${name}.`);
    return { id: r.id ? Number(r.id) : null, name, note, price };
  });
  const lower = clean.map((r) => r.name.toLowerCase());
  if (new Set(lower).size !== lower.length) throw new Error('Two ticket types have the same name.');
  const have = await listTypes(eventId, true);
  const stmts = [];
  for (const [i, r] of clean.entries()) {
    if (r.id && have.some((h) => h.id === r.id)) stmts.push(DB().prepare('UPDATE ticket_types SET name = ?, note = ?, price = ?, sort = ?, active = 1 WHERE id = ? AND event_id = ?').bind(r.name, r.note, r.price, i, r.id, eventId));
    else stmts.push(DB().prepare('INSERT INTO ticket_types (event_id, name, note, price, sort) VALUES (?,?,?,?,?)').bind(eventId, r.name, r.note, r.price, i));
  }
  for (const h of have.filter((h) => h.active && !clean.some((r) => r.id === h.id))) {
    const used = await DB().prepare(`SELECT 1 FROM tickets WHERE type_id = ?1 UNION SELECT 1 FROM ticket_orders o, json_each(o.items) j
      WHERE o.event_id = ?2 AND json_extract(j.value, '$.t') = ?1 LIMIT 1`).bind(h.id, eventId).first();
    stmts.push(used ? DB().prepare('UPDATE ticket_types SET active = 0 WHERE id = ?').bind(h.id) : DB().prepare('DELETE FROM ticket_types WHERE id = ?').bind(h.id));
  }
  await DB().batch(stmts);
  return listTypes(eventId);
}
/** Which kinds a sale of `count` tickets is: one type → all of it; several → the counts picked must add up. */
function kindsFor(types: TicketType[], count: number, kinds?: Record<string, number>) {
  if (!types.length) throw new Error('This event has no ticket types yet.');
  if (types.length === 1) return Array<TicketType>(count).fill(types[0]);
  const out: TicketType[] = [];
  for (const t of types) { const q = Math.max(0, Math.round(Number(kinds?.[t.id] ?? 0))); for (let i = 0; i < q; i++) out.push(t); }
  if (out.length !== count) throw new Error(`Pick which kind each ticket is: ${out.length} of ${count} picked.`);
  return out;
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
  const priced = types.filter((t) => t.price > 0); // GiveButter can't take $0, so free types are paper-only
  const open = !!e.tix_on && !!e.tix_online && !!e.gb_url && !closed && left !== 0 && priced.length > 0;
  return { open, left, closed, soldOut: left === 0, types, priced };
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
export async function blockPlan(eventId: number, studentIds: number[], perStudent: number, start?: number) {
  const next = await nextNo(eventId);
  const first = Math.max(next, start ?? next);
  const { n } = (await DB().prepare('SELECT COUNT(*) AS n FROM ticket_blocks WHERE event_id = ?').bind(eventId).first<{ n: number }>())!;
  return studentIds.map((sid, i) => ({ student_id: sid, letter: LETTERS(n + i), first_no: first + i * perStudent, last_no: first + (i + 1) * perStudent - 1 }));
}
export async function makeBlocks(eventId: number, studentIds: number[], perStudent: number, start?: number) {
  const e = await getTicketEvent(eventId);
  if (!e) throw new Error('Event not found.');
  if (!studentIds.length) throw new Error('Pick at least one student.');
  if (!(perStudent >= 1 && perStudent <= 500)) throw new Error('Tickets per student: use a number from 1 to 500.');
  if (start !== undefined && start < (await nextNo(eventId))) throw new Error(`Numbers up to #${no4((await nextNo(eventId)) - 1)} are already used.`);
  const total = studentIds.length * perStudent;
  if (e.tix_limit && (await issuedCount(eventId)) + total > e.tix_limit) throw new Error(`That’s more than the ${e.tix_limit} tickets set for this event.`);
  const plan = await blockPlan(eventId, studentIds, perStudent, start);
  const ids: number[] = [];
  for (const p of plan) {
    const r = await DB().prepare('INSERT INTO ticket_blocks (event_id, letter, student_id, first_no, last_no) VALUES (?,?,?,?,?)')
      .bind(eventId, p.letter, p.student_id, p.first_no, p.last_no).run();
    const blockId = Number(r.meta.last_row_id); ids.push(blockId);
    await insertTickets(eventId, p.first_no, perStudent, { block_id: blockId, seller_id: p.student_id });
  }
  return ids;
}
export async function reassignBlock(blockId: number, studentId: number) {
  await DB().batch([
    DB().prepare('UPDATE ticket_blocks SET student_id = ? WHERE id = ?').bind(studentId, blockId),
    DB().prepare('UPDATE tickets SET seller_id = ? WHERE block_id = ?').bind(studentId, blockId),
  ]);
}
/** The student hands back the tickets they didn't sell: those can't be used at the door any more. */
export async function takeBackUnsold(blockId: number) {
  const r = await DB().prepare('UPDATE tickets SET void = 1 WHERE block_id = ? AND sold_at IS NULL AND void = 0').bind(blockId).run();
  return r.meta.changes ?? 0;
}
export async function voidBlock(blockId: number) {
  await DB().prepare('UPDATE tickets SET void = 1 WHERE block_id = ?').bind(blockId).run();
}
export async function markPrinted(blockIds: number[]) {
  if (!blockIds.length) return;
  await DB().prepare(`UPDATE ticket_blocks SET printed_at = ? WHERE id IN (${blockIds.map(() => '?').join(',')}) AND printed_at IS NULL`).bind(nowSql(), ...blockIds).run();
}

/** Record who bought paper tickets (by number). Only tickets in `allowedBlocks` when given (students). */
export async function recordSale(eventId: number, nos: number[], buyer: { name: string; contact: string; paid_by: string; kinds?: Record<string, number> }, allowedSeller?: number) {
  const name = buyer.name.trim().slice(0, 120), contact = buyer.contact.trim().slice(0, 120);
  if (!nos.length) throw new Error('Type the ticket numbers.');
  if (!name) throw new Error('Add the buyer’s name.');
  const paid = ['cash', 'check', 'card'].includes(buyer.paid_by) ? buyer.paid_by : 'cash';
  const rows = await ticketsByNo(eventId, nos);
  const missing = nos.filter((n) => !rows.some((r) => r.no === n));
  if (missing.length) throw new Error(`No ticket ${missing.map(no4).join(', ')} for this event.`);
  for (const r of rows) {
    if (r.void) throw new Error(`Ticket ${no4(r.no)} was voided.`);
    if (r.order_id) throw new Error(`Ticket ${no4(r.no)} was sold online.`);
    if (allowedSeller !== undefined && r.seller_id !== allowedSeller) throw new Error(`Ticket ${no4(r.no)} isn’t in your blocks.`);
  }
  const kinds = kindsFor(await listTypes(eventId), rows.length, buyer.kinds);
  const t = nowSql();
  rows.sort((a, b) => a.no - b.no);
  await DB().batch(rows.map((r, i) => DB().prepare('UPDATE tickets SET buyer_name = ?, buyer_contact = ?, paid_by = ?, sold_at = COALESCE(sold_at, ?), type_id = ?, price = ? WHERE id = ?')
    .bind(name, contact, paid, t, kinds[i].id, kinds[i].price, r.id)));
  return mix(kinds.map((k) => k.name), true);
}
/** Editors' block sales list: set or clear each ticket's buyer. */
export async function saveBlockSales(blockId: number, rows: { id: number; name: string; contact: string; paid_by: string; sold: boolean; type_id?: number | null }[]) {
  const b = await DB().prepare('SELECT event_id FROM ticket_blocks WHERE id = ?').bind(blockId).first<{ event_id: number }>();
  if (!b) throw new Error('That block is gone.');
  const types = await listTypes(b.event_id, true), live = types.filter((x) => x.active);
  const t = nowSql();
  await DB().batch(rows.map((r) => {
    if (!(r.sold || r.name.trim())) return DB().prepare("UPDATE tickets SET buyer_name = '', buyer_contact = '', paid_by = NULL, sold_at = NULL, type_id = NULL, price = NULL WHERE id = ? AND block_id = ? AND checked_in_at IS NULL").bind(r.id, blockId);
    const ty = types.find((x) => x.id === Number(r.type_id)) ?? (live.length === 1 ? live[0] : null);
    return DB().prepare('UPDATE tickets SET buyer_name = ?, buyer_contact = ?, paid_by = ?, sold_at = COALESCE(sold_at, ?), type_id = COALESCE(?, type_id), price = CASE WHEN ? IS NULL THEN price WHEN type_id IS ? THEN COALESCE(price, ?) ELSE ? END WHERE id = ? AND block_id = ?')
      .bind(r.name.trim().slice(0, 120), r.contact.trim().slice(0, 120), ['cash', 'check', 'card'].includes(r.paid_by) ? r.paid_by : 'cash', t, ty?.id ?? null, ty?.id ?? null, ty?.id ?? null, ty?.price ?? null, ty?.price ?? null, r.id, blockId);
  }));
}
async function ticketsByNo(eventId: number, nos: number[]) {
  if (!nos.length) return [];
  const { results } = await DB().prepare(`SELECT * FROM tickets WHERE event_id = ? AND no IN (${nos.map(() => '?').join(',')})`).bind(eventId, ...nos).all<Ticket>();
  return results;
}
/** "0080, 0081" / "80-85" / "#0080" → [80, 81] */
export function parseNos(s: string) {
  const out = new Set<number>();
  for (const part of String(s ?? '').split(/[,\s]+/).filter(Boolean)) {
    const m = part.replace(/#/g, '').match(/^(\d+)(?:[-–](\d+))?$/);
    if (!m) throw new Error(`“${part}” isn’t a ticket number.`);
    const a = Number(m[1]), b = m[2] ? Number(m[2]) : a;
    if (b < a || b - a > 500) throw new Error(`“${part}” isn’t a ticket number range.`);
    for (let n = a; n <= b; n++) out.add(n);
  }
  return [...out];
}

/* ---------- students ---------- */
export async function listStudents(all = false) {
  const { results } = await DB().prepare(`SELECT s.*, (SELECT COUNT(*) FROM tickets t WHERE t.seller_id = s.id AND t.sold_at IS NOT NULL AND t.void = 0 AND substr(t.sold_at, 1, 4) = strftime('%Y','now')) AS sold
    FROM students s ${all ? '' : 'WHERE s.active = 1'} ORDER BY s.name COLLATE NOCASE`).all<Student & { sold: number }>();
  return results;
}
export async function addStudent(name: string, info = '') {
  name = name.trim().slice(0, 80); info = info.trim().slice(0, 60);
  if (!name) throw new Error('Add the student’s name.');
  const code = await newStudentCode();
  const r = await DB().prepare('INSERT INTO students (name, info, code) VALUES (?,?,?)').bind(name, info, code).run();
  return { id: Number(r.meta.last_row_id), code };
}
export async function updateStudent(id: number, name: string, info: string) {
  name = name.trim().slice(0, 80);
  if (!name) throw new Error('Add the student’s name.');
  await DB().prepare('UPDATE students SET name = ?, info = ? WHERE id = ?').bind(name, info.trim().slice(0, 60), id).run();
}
export async function newCodeFor(id: number) {
  const code = await newStudentCode();
  await DB().prepare('UPDATE students SET code = ? WHERE id = ?').bind(code, id).run();
  return code;
}
/** Students with tickets are kept (hidden) for the records; others are deleted. */
export async function removeStudent(id: number) {
  const used = await DB().prepare('SELECT 1 FROM tickets WHERE seller_id = ? UNION SELECT 1 FROM ticket_blocks WHERE student_id = ? LIMIT 1').bind(id, id).first();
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

/* The /sell cookie: "<student id>.<signature>", signed with a random key kept in settings ('seller_key'). The code itself
   isn't in the cookie, so codes can't be guessed by setting the cookie by hand, and a new code signs the student out. */
async function sellerKey() {
  const row = await DB().prepare("SELECT value FROM settings WHERE key = 'seller_key'").first<{ value: string }>();
  if (row) return JSON.parse(row.value) as string;
  const k = [...crypto.getRandomValues(new Uint8Array(32))].map((b) => b.toString(16).padStart(2, '0')).join('');
  await DB().prepare("INSERT OR IGNORE INTO settings (key, value) VALUES ('seller_key', ?)").bind(JSON.stringify(k)).run();
  return JSON.parse((await DB().prepare("SELECT value FROM settings WHERE key = 'seller_key'").first<{ value: string }>())!.value) as string;
}
async function sellerSig(st: Student) {
  const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(await sellerKey()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(`${st.id}:${st.code}`));
  return [...new Uint8Array(sig)].map((b) => b.toString(16).padStart(2, '0')).join('');
}
export async function sellerCookie(st: Student) { return `${st.id}.${await sellerSig(st)}`; }
export async function studentFromCookie(v: string | undefined) {
  const m = String(v ?? '').match(/^(\d+)\.([0-9a-f]{64})$/);
  if (!m) return null;
  const st = await DB().prepare('SELECT * FROM students WHERE id = ? AND active = 1').bind(Number(m[1])).first<Student>();
  if (!st) return null;
  const want = await sellerSig(st);
  let d = 0; for (let i = 0; i < 64; i++) d |= want.charCodeAt(i) ^ m[2].charCodeAt(i);
  return d === 0 ? st : null;
}

/* ---------- online orders (GiveButter) ---------- */
/** The ticket counts from a form or link: q<type id>=<count>, only types sold online. */
export function pickQty(get: (k: string) => string | null, priced: TicketType[]) {
  const out: Record<number, number> = {};
  for (const t of priced) out[t.id] = Math.max(0, Math.min(20, Math.round(Number(get(`q${t.id}`)) || 0)));
  return out;
}
export async function createOrder(eventId: number, o: { name: string; email: string; phone: string; qty: Record<number, number>; seller?: string }) {
  const e = await getTicketEvent(eventId);
  if (!e) throw new Error('Event not found.');
  const st = await onlineStatus(e);
  if (!st.open) throw new Error(st.soldOut ? 'Sorry, this event is sold out.' : 'Online ticket sales are closed for this event.');
  const name = o.name.trim().slice(0, 120), email = o.email.trim().toLowerCase().slice(0, 160), phone = o.phone.trim().slice(0, 40);
  const items: Item[] = st.priced.map((t) => ({ t: t.id, q: Math.max(0, Math.round(Number(o.qty[t.id] ?? 0))), p: t.price })).filter((i) => i.q > 0);
  const qty = items.reduce((n, i) => n + i.q, 0), amount = items.reduce((n, i) => n + i.q * i.p, 0);
  if (!name) throw new Error('Add your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Check your email address. Your tickets are sent there.');
  if (!(qty >= 1 && qty <= 20)) throw new Error('Pick 1 to 20 tickets.');
  if (st.left !== null && qty > st.left) throw new Error(`Only ${st.left} tickets are left.`);
  const seller = o.seller ? await studentByCode(o.seller) : null;
  const token = crypto.randomUUID().replace(/-/g, '');
  await DB().prepare('INSERT INTO ticket_orders (event_id, token, name, email, phone, qty, amount, seller_id, items) VALUES (?,?,?,?,?,?,?,?,?)')
    .bind(eventId, token, name, email, phone, qty, amount, seller?.id ?? null, JSON.stringify(items)).run();
  return { token, gbUrl: payUrl(e.gb_url!, token, amount) };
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
  // Only the first of two deliveries arriving together gets past this (it flips pending → paid); the other stops here.
  const r = await DB().prepare("UPDATE ticket_orders SET status = 'paid', paid_at = ?, gb_tid = COALESCE(?, gb_tid) WHERE id = ? AND status = 'pending'").bind(t, gbTid, orderId).run();
  if (!r.meta.changes) return { ...o, status: 'paid' as const };
  if (!(await orderTickets(orderId)).length) {
    const items = parseItems(o);
    const list = items.length ? items : [{ t: 0, q: o.qty, p: o.qty ? Math.round(o.amount / o.qty) : 0 }];
    for (const it of list) {
      await insertTickets(o.event_id, await nextNo(o.event_id), it.q, { order_id: o.id, seller_id: o.seller_id, buyer_name: o.name, buyer_contact: o.phone || o.email, paid_by: 'card', sold_at: t, type_id: it.t || null, price: it.p });
    }
  }
  return { ...o, status: 'paid' as const, paid_at: t };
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
  const m = await mixBy(eventId, 'block_id');
  return results.map((b) => ({ ...b, mix: m.get(b.id) ?? '' }));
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
export async function blockTickets(blockId: number) {
  const { results } = await DB().prepare('SELECT t.*, y.name AS type_name FROM tickets t LEFT JOIN ticket_types y ON y.id = t.type_id WHERE t.block_id = ? ORDER BY t.no').bind(blockId).all<Ticket & { type_name: string | null }>();
  return results;
}

/* ---------- student seller page (/sell) ---------- */
/** Upcoming ticketed events where this student has blocks or online sales credited, soonest first. */
export async function sellerEvents(studentId: number) {
  const { results } = await DB().prepare(`SELECT e.* FROM events e WHERE e.tix_on = 1 AND e.date >= date('now', '-1 day')
      AND (EXISTS (SELECT 1 FROM ticket_blocks b WHERE b.event_id = e.id AND b.student_id = ?) OR EXISTS (SELECT 1 FROM tickets t WHERE t.event_id = e.id AND t.seller_id = ?))
    ORDER BY e.date, e.time`).bind(studentId, studentId).all<TicketEvent>();
  return results;
}
/** One student's tickets for one event: their blocks (with each ticket) plus sold/left counts. */
export async function sellerView(eventId: number, studentId: number) {
  const [{ results: blocks }, { results: tickets }] = await Promise.all([
    DB().prepare('SELECT * FROM ticket_blocks WHERE event_id = ? AND student_id = ? ORDER BY first_no').bind(eventId, studentId).all<Block>(),
    DB().prepare('SELECT t.*, y.name AS type_name FROM tickets t LEFT JOIN ticket_types y ON y.id = t.type_id WHERE t.event_id = ? AND t.seller_id = ? AND t.void = 0 ORDER BY t.no').bind(eventId, studentId).all<Ticket & { type_name: string | null }>(),
  ]);
  const sold = tickets.filter((t) => t.sold_at).length;
  const left = tickets.filter((t) => t.block_id && !t.sold_at).length;
  return { blocks: blocks.map((b) => ({ ...b, tickets: tickets.filter((t) => t.block_id === b.id) })), sold, left };
}
/** The number of a paper ticket from its code, only if it's in this student's blocks (for /sell's camera). */
export async function ticketNoForSeller(eventId: number, code: string, studentId: number) {
  const t = await DB().prepare('SELECT no FROM tickets WHERE event_id = ? AND code = ? AND seller_id = ? AND block_id IS NOT NULL AND void = 0').bind(eventId, cleanCode(code), studentId).first<{ no: number }>();
  return t?.no ?? null;
}
