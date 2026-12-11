/**
 * Ticket sales (mockups: design canvas page "Tickets").
 * - Editors make numbered ticket blocks for students; each ticket has its own code + QR code.
 * - Students (6-digit seller code, no account) record who bought their paper tickets at /sell.
 * - Online buyers fill in our checkout, pay on GiveButter; GiveButter's webhook marks the order paid.
 * - The door scanner checks tickets in (and keeps a copy of the list for when the internet is down).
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
}
export interface Order {
  id: number; event_id: number; token: string; name: string; email: string; phone: string; qty: number; amount: number;
  seller_id: number | null; status: 'pending' | 'paid' | 'refunded'; gb_tid: string | null; created_at: string; paid_at: string | null; refunded: number;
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
export interface TicketSettings { tix_on: boolean; tix_price: number; tix_limit: number | null; tix_online: boolean; tix_close: string | null; tix_name: string; tix_note: string; gb_url: string }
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
    : !(e.tix_price > 0) ? 'Set a price to open online sales.'
    : st.soldOut ? 'All tickets are taken, so online sales are closed.'
    : st.closed ? 'The online sales close time has passed.' : 'Online sales are closed.';
  return { open: false, text: `The Buy tickets box isn’t showing: ${why}` };
}
export async function saveTicketSettings(eventId: number, s: Partial<TicketSettings>) {
  const cur = await getTicketEvent(eventId);
  if (!cur) throw new Error('Event not found.');
  const v = {
    tix_on: s.tix_on === undefined ? cur.tix_on : s.tix_on ? 1 : 0,
    tix_price: s.tix_price === undefined ? cur.tix_price : Math.max(0, Math.round(Number(s.tix_price))),
    tix_limit: s.tix_limit === undefined ? cur.tix_limit : s.tix_limit ? Math.max(1, Math.round(Number(s.tix_limit))) : null,
    tix_online: s.tix_online === undefined ? cur.tix_online : s.tix_online ? 1 : 0,
    tix_close: s.tix_close === undefined ? cur.tix_close : s.tix_close || null,
    tix_name: s.tix_name === undefined ? cur.tix_name : String(s.tix_name).trim().slice(0, 80) || null,
    tix_note: s.tix_note === undefined ? cur.tix_note : String(s.tix_note).trim().slice(0, 120) || null,
    gb_url: s.gb_url === undefined ? cur.gb_url : String(s.gb_url).trim() || null,
  };
  if (Number.isNaN(v.tix_price)) throw new Error('Use a price like 12.00.');
  if (s.gb_url !== undefined) v.gb_url = cleanGbUrl(v.gb_url);
  const gb_code = v.gb_url ? (new URL(v.gb_url).pathname.replace(/\/+$/, '').split('/').pop() || null) : null;
  if (v.tix_limit !== null) {
    const used = await issuedCount(eventId);
    if (v.tix_limit < used) throw new Error(`${used} tickets are already made, so the limit can’t be lower than that.`);
  }
  await DB().prepare(`UPDATE events SET tix_on=?, tix_price=?, tix_limit=?, tix_online=?, tix_close=?, tix_name=?, tix_note=?, gb_url=?, gb_code=? WHERE id=?`)
    .bind(v.tix_on, v.tix_price, v.tix_limit, v.tix_online, v.tix_close, v.tix_name, v.tix_note, v.gb_url, gb_code, eventId).run();
}

/** Online sales are open: selling on, online on, GiveButter linked, before the close time, tickets left. */
export async function onlineStatus(e: TicketEvent) {
  const left = e.tix_limit ? Math.max(0, e.tix_limit - (await issuedCount(e.id))) : null;
  const localNow = new Intl.DateTimeFormat('sv-SE', { timeZone: 'America/Indiana/Indianapolis', dateStyle: 'short', timeStyle: 'short' }).format(new Date()).replace(' ', 'T');
  const closed = !!e.tix_close && localNow >= e.tix_close;
  const open = !!e.tix_on && !!e.tix_online && !!e.gb_url && !closed && left !== 0 && e.tix_price > 0;
  return { open, left, closed, soldOut: left === 0 };
}

export async function issuedCount(eventId: number) {
  return (await DB().prepare('SELECT COUNT(*) AS n FROM tickets WHERE event_id = ? AND void = 0').bind(eventId).first<{ n: number }>())?.n ?? 0;
}
async function nextNo(eventId: number) {
  return ((await DB().prepare('SELECT MAX(no) AS n FROM tickets WHERE event_id = ?').bind(eventId).first<{ n: number | null }>())?.n ?? 0) + 1;
}
const LETTERS = (i: number) => { let s = ''; i++; while (i > 0) { const m = (i - 1) % 26; s = String.fromCharCode(65 + m) + s; i = Math.floor((i - 1) / 26); } return s; };

/** Insert `count` tickets numbered from `first`, with fresh unique codes. */
async function insertTickets(eventId: number, first: number, count: number, fields: { block_id?: number | null; order_id?: number | null; seller_id?: number | null; buyer_name?: string; buyer_contact?: string; paid_by?: string | null; sold_at?: string | null }) {
  const issued = nowSql();
  const stmts = [];
  for (let i = 0; i < count; i++) {
    stmts.push(DB().prepare(`INSERT INTO tickets (event_id, no, code, block_id, order_id, seller_id, buyer_name, buyer_contact, paid_by, sold_at, issued_at) VALUES (?,?,?,?,?,?,?,?,?,?,?)`)
      .bind(eventId, first + i, randomCode(), fields.block_id ?? null, fields.order_id ?? null, fields.seller_id ?? null, fields.buyer_name ?? '', fields.buyer_contact ?? '', fields.paid_by ?? null, fields.sold_at ?? null, issued));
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
export async function recordSale(eventId: number, nos: number[], buyer: { name: string; contact: string; paid_by: string }, allowedSeller?: number) {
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
  const t = nowSql();
  await DB().batch(rows.map((r) => DB().prepare('UPDATE tickets SET buyer_name = ?, buyer_contact = ?, paid_by = ?, sold_at = COALESCE(sold_at, ?) WHERE id = ?').bind(name, contact, paid, t, r.id)));
}
/** Editors' block sales list: set or clear each ticket's buyer. */
export async function saveBlockSales(blockId: number, rows: { id: number; name: string; contact: string; paid_by: string; sold: boolean }[]) {
  const t = nowSql();
  await DB().batch(rows.map((r) => r.sold || r.name.trim()
    ? DB().prepare('UPDATE tickets SET buyer_name = ?, buyer_contact = ?, paid_by = ?, sold_at = COALESCE(sold_at, ?) WHERE id = ? AND block_id = ?').bind(r.name.trim().slice(0, 120), r.contact.trim().slice(0, 120), ['cash', 'check', 'card'].includes(r.paid_by) ? r.paid_by : 'cash', t, r.id, blockId)
    : DB().prepare("UPDATE tickets SET buyer_name = '', buyer_contact = '', paid_by = NULL, sold_at = NULL WHERE id = ? AND block_id = ? AND checked_in_at IS NULL").bind(r.id, blockId)));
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
export async function createOrder(eventId: number, o: { name: string; email: string; phone: string; qty: number; seller?: string }) {
  const e = await getTicketEvent(eventId);
  if (!e) throw new Error('Event not found.');
  const st = await onlineStatus(e);
  if (!st.open) throw new Error(st.soldOut ? 'Sorry, this event is sold out.' : 'Online ticket sales are closed for this event.');
  const name = o.name.trim().slice(0, 120), email = o.email.trim().toLowerCase().slice(0, 160), phone = o.phone.trim().slice(0, 40);
  const qty = Math.round(Number(o.qty));
  if (!name) throw new Error('Add your name.');
  if (!/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new Error('Check your email address. Your tickets are sent there.');
  if (!(qty >= 1 && qty <= 20)) throw new Error('Pick 1 to 20 tickets.');
  if (st.left !== null && qty > st.left) throw new Error(`Only ${st.left} tickets are left.`);
  const seller = o.seller ? await studentByCode(o.seller) : null;
  const token = crypto.randomUUID().replace(/-/g, '');
  await DB().prepare('INSERT INTO ticket_orders (event_id, token, name, email, phone, qty, amount, seller_id) VALUES (?,?,?,?,?,?,?,?)')
    .bind(eventId, token, name, email, phone, qty, qty * e.tix_price, seller?.id ?? null).run();
  return { token, gbUrl: payUrl(e.gb_url!, token, qty * e.tix_price) };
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
  const { results } = await DB().prepare('SELECT * FROM tickets WHERE order_id = ? ORDER BY no').bind(orderId).all<Ticket>();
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
  const have = (await orderTickets(orderId)).length;
  if (have < o.qty) await insertTickets(o.event_id, await nextNo(o.event_id), o.qty - have, { order_id: o.id, seller_id: o.seller_id, buyer_name: o.name, buyer_contact: o.phone || o.email, paid_by: 'card', sold_at: t });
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
  const e = await getTicketEvent(o.event_id);
  const rid = refundId || `full:${ids[0]}`;
  const amt = cents && cents > 0 ? cents : Math.max(0, o.amount - o.refunded) || o.amount;
  const ins = await DB().prepare('INSERT OR IGNORE INTO ticket_refunds (gb_id, order_id, amount) VALUES (?, ?, ?)').bind(rid, o.id, amt).run();
  if (!ins.meta.changes) return { status: 'already' as const };

  const refunded = o.refunded + amt;
  const live = (await DB().prepare('SELECT id FROM tickets WHERE order_id = ? AND void = 0 ORDER BY (checked_in_at IS NULL) DESC, no DESC').bind(o.id).all<{ id: number }>()).results;
  const price = e?.tix_price || (o.qty ? Math.round(o.amount / o.qty) : 0);
  const remaining = o.amount - refunded;
  const keep = !cents || remaining <= 0 || !price ? 0 : Math.min(live.length, Math.floor(remaining / price));
  const drop = live.slice(0, live.length - keep);
  await DB().batch([
    DB().prepare('UPDATE ticket_orders SET refunded = ?, status = ? WHERE id = ?').bind(refunded, keep ? 'paid' : 'refunded', o.id),
    DB().prepare('UPDATE ticket_refunds SET voided = ? WHERE gb_id = ?').bind(drop.length, rid),
    ...drop.map((t) => DB().prepare('UPDATE tickets SET void = 1 WHERE id = ?').bind(t.id)),
  ]);
  return { status: 'ok' as const, voided: drop.length, kept: keep };
}

/* ---------- the door ---------- */
export interface DoorTicket { code: string; no: number; name: string; seller: string; source: 'online' | 'block'; block: string | null; sold: boolean; issued: string; in: string | null; void: boolean; part: string }
/** Everything the scanner needs, small enough to keep on the phone. */
export async function doorList(eventId: number): Promise<DoorTicket[]> {
  const { results } = await DB().prepare(`SELECT t.*, s.name AS seller_name, b.letter, o.qty AS oq,
      (SELECT COUNT(*) FROM tickets t2 WHERE t2.order_id = t.order_id AND t2.no <= t.no) AS oi
    FROM tickets t LEFT JOIN students s ON s.id = t.seller_id LEFT JOIN ticket_blocks b ON b.id = t.block_id LEFT JOIN ticket_orders o ON o.id = t.order_id
    WHERE t.event_id = ? ORDER BY t.no`).bind(eventId).all<Ticket & { seller_name: string | null; letter: string | null; oq: number | null; oi: number }>();
  return results.map((t) => ({
    code: t.code, no: t.no, name: t.buyer_name, seller: t.seller_name ?? '', source: t.order_id ? 'online' : 'block', block: t.letter,
    sold: !!t.sold_at, issued: t.issued_at, in: t.checked_in_at, void: !!t.void, part: t.order_id && t.oq ? `Ticket ${t.oi} of ${t.oq}` : '',
  }));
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
  return { sold: sold?.n ?? 0, online: online?.n ?? 0, credited: credited?.n ?? 0, byStudents: byStudents?.n ?? 0, out: out?.n ?? 0, checkedIn: inn?.n ?? 0, orders: orders?.n ?? 0, blocks: blocksN, issued: await issuedCount(eventId) };
}
export async function listBlocks(eventId: number) {
  const { results } = await DB().prepare(`SELECT b.*, s.name AS student, s.code AS student_code,
      (SELECT COUNT(*) FROM tickets t WHERE t.block_id = b.id AND t.void = 0) AS total,
      (SELECT COUNT(*) FROM tickets t WHERE t.block_id = b.id AND t.void = 0 AND t.sold_at IS NOT NULL) AS sold,
      (SELECT COUNT(*) FROM tickets t WHERE t.block_id = b.id AND t.void = 0 AND t.sold_at IS NOT NULL AND t.buyer_name != '') AS buyers,
      (SELECT COUNT(*) FROM ticket_blocks b2 WHERE b2.event_id = b.event_id AND b2.student_id = b.student_id AND b2.id <= b.id) AS nth
    FROM ticket_blocks b LEFT JOIN students s ON s.id = b.student_id WHERE b.event_id = ? ORDER BY b.id`).bind(eventId).all<Block & { student: string | null; student_code: string | null; total: number; sold: number; buyers: number; nth: number }>();
  return results;
}
export async function listOrders(eventId: number, limit?: number) {
  const { results } = await DB().prepare(`SELECT o.*, s.name AS seller, (SELECT GROUP_CONCAT(no) FROM tickets t WHERE t.order_id = o.id) AS nos
    FROM ticket_orders o LEFT JOIN students s ON s.id = o.seller_id WHERE o.event_id = ? AND o.status != 'pending' ORDER BY o.paid_at DESC, o.id DESC ${limit ? `LIMIT ${Number(limit)}` : ''}`)
    .bind(eventId).all<Order & { seller: string | null; nos: string | null }>();
  return results;
}
export async function listAllTickets(eventId: number) {
  const { results } = await DB().prepare(`SELECT t.*, s.name AS seller, b.letter FROM tickets t LEFT JOIN students s ON s.id = t.seller_id LEFT JOIN ticket_blocks b ON b.id = t.block_id WHERE t.event_id = ? ORDER BY t.no`)
    .bind(eventId).all<Ticket & { seller: string | null; letter: string | null }>();
  return results;
}
export async function blockTickets(blockId: number) {
  const { results } = await DB().prepare('SELECT * FROM tickets WHERE block_id = ? ORDER BY no').bind(blockId).all<Ticket>();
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
    DB().prepare('SELECT * FROM tickets WHERE event_id = ? AND seller_id = ? AND void = 0 ORDER BY no').bind(eventId, studentId).all<Ticket>(),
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
