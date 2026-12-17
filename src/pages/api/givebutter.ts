/**
 * GiveButter webhook (GiveButter dashboard → Settings → Integrations → Webhooks; events: transaction.succeeded, refund.created).
 * GiveButter sends the webhook's signing secret in a `Signature` header; it must match GIVEBUTTER_WEBHOOK_SECRET.
 *
 * Buyers pay with a one-time donation of the order's amount: our checkout sends them to the campaign's donation link with
 * ?amount= filled in and the order token as utm_content (see payUrl in lib/tickets.ts).
 * One campaign can be shared by any number of events.
 * transaction.succeeded → find the events using that campaign, find the order by the token in the UTM values (or else the
 * buyer's newest pending order with the same email), mark it paid, issue the tickets and email them. If they gave less than
 * the order, they get as many tickets as the gift covers; more is a donation. A payment with ticket line items and no
 * order (someone bought straight on GiveButter) still gets tickets, as many as the money covers.
 * refund.created → the order's tickets stop working: all of them for a full refund, or as many as a partial refund
 *   no longer covers (unused tickets first). Each refund counts once, even if GiveButter sends it again.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { fulfillOrder, refundOrder, linkGbIds, studentByCode, nowSql, listTypes, coverItems, parseItems, soldOnline, minusItems, topUpOrder } from '../../lib/tickets';
import { sendTicketEmail } from '../../lib/ticket-mail';

const DB = () => env.DB;
/** A 200 answer, with what was done (also logged, without personal details, so `wrangler tail` shows why). */
const ok = (note = 'ok') => { console.log(`givebutter webhook: ${note}`); return new Response(note, { status: 200 }); };

function sameSecret(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

interface LineItem { type?: string; subtype?: string; description?: string; quantity?: number; price?: number; total?: number }
interface Tx {
  id: string | number; campaign_code?: string; campaign_id?: number; first_name?: string; last_name?: string; email?: string; phone?: string;
  amount?: number; transactions?: { id?: string | number; line_items?: LineItem[] }[]; line_items?: LineItem[];
  custom_fields?: { title?: string; value?: unknown }[]; utm_parameters?: unknown;
}

/** Tickets bought, from the line items (anything typed or described as a ticket). */
function ticketQty(tx: Tx) {
  const items = [...(tx.line_items ?? []), ...(tx.transactions ?? []).flatMap((t) => t.line_items ?? [])];
  return items.filter((i) => /ticket/i.test(`${i.type ?? ''} ${i.subtype ?? ''} ${i.description ?? ''}`)).reduce((n, i) => n + (Number(i.quantity) || 1), 0);
}
/** A UTM value, whether GiveButter sends {utm_content: "…"}, {content: "…"} or [{name/key: "utm_content", value: "…"}]. */
function utm(tx: Tx, key: string): string {
  const want = (k: unknown) => String(k ?? '').toLowerCase().replace(/^utm_/, '') === key;
  const walk = (v: unknown): string => {
    if (!v || typeof v !== 'object') return '';
    if (Array.isArray(v)) { for (const x of v) { const r = walk(x); if (r) return r; } return ''; }
    const o = v as Record<string, unknown>;
    if ((want(o.name) || want(o.key)) && o.value != null) return String(o.value);
    for (const [k, x] of Object.entries(o)) { if (want(k) && (typeof x === 'string' || typeof x === 'number')) return String(x); const r = walk(x); if (r) return r; }
    return '';
  };
  let v: unknown = tx.utm_parameters;
  if (typeof v === 'string') { try { v = JSON.parse(v); } catch { v = Object.fromEntries(new URLSearchParams(v as string)); } }
  return walk(v).trim();
}
/** A seller code from a custom question (e.g. "Student seller code") or a utm_content that is exactly 6 digits. */
function sellerCode(tx: Tx) {
  for (const f of tx.custom_fields ?? []) if (/seller|student/i.test(f.title ?? '')) { const d = String(f.value ?? '').replace(/\D/g, ''); if (d.length === 6) return d; }
  const c = utm(tx, 'content');
  return /^\d{6}$/.test(c) ? c : null;
}

export const POST: APIRoute = async ({ request, url }) => {
  const secret = (env as unknown as { GIVEBUTTER_WEBHOOK_SECRET?: string }).GIVEBUTTER_WEBHOOK_SECRET ?? '';
  if (!secret) return new Response('Webhook secret not set', { status: 503 });
  if (!sameSecret(request.headers.get('Signature') ?? request.headers.get('signature') ?? '', secret)) return new Response('Bad signature', { status: 401 });
  const body = await request.json().catch(() => null) as { event?: string; data?: any } | null;
  if (!body?.event || !body.data) return new Response('Bad request', { status: 400 });

  if (body.event === 'refund.created') {
    const d = body.data;
    const ids = [d.transaction_id, d.transaction?.id, d.transaction?.transaction_id, d.parent_transaction_id].filter((x) => x != null).map(String);
    const cents = d.amount != null && !isNaN(Number(d.amount)) ? Math.round(Number(d.amount) * 100) : null;
    const r = await refundOrder(ids, String(d.id ?? ''), cents);
    return ok(r.status === 'ok' ? `voided ${r.voided}, kept ${r.kept}` : r.status);
  }
  if (body.event !== 'transaction.succeeded') return ok('ignored');

  const tx = body.data as Tx;
  const tid = String(tx.id);
  if (!tid || tid === 'undefined') return new Response('Bad request', { status: 400 });
  if (await DB().prepare('SELECT 1 FROM ticket_orders WHERE gb_tid = ?1 UNION SELECT 1 FROM ticket_gb_ids WHERE gb_id = ?1').bind(tid).first()) return ok('already done');
  // One campaign can serve many events: look at every event that uses it. GiveButter sends the campaign's short code
  // ("UH6JD1"); the event keeps the last part of the campaign link, which is the code itself or a name ending in
  // "-<code>" ("fish-fry-2026-test-uh6jd1"). Either matches, any case.
  const code = String(tx.campaign_code ?? '').trim().toLowerCase();
  console.log(`givebutter webhook: transaction for campaign ${code || '(none)'}, order token ${/^[0-9a-f]{32}$/.test(utm(tx, 'content').toLowerCase()) ? 'given' : 'missing'}`);
  const { results: evs } = /^[a-z0-9-]+$/.test(code)
    ? await DB().prepare(`SELECT id FROM events WHERE lower(gb_code) = ?1 OR substr(lower(gb_code), -length(?1) - 1) = '-' || ?1`).bind(code).all<{ id: number }>()
    : { results: [] as { id: number }[] };
  if (!evs.length) return ok('not a ticket campaign');
  const evIds = evs.map((e) => e.id);
  const inEvents = `event_id IN (${evIds.map(() => '?').join(',')})`;

  const email = String(tx.email ?? '').trim().toLowerCase();
  const paid = Math.round(Number(tx.amount ?? 0) * 100);
  const qty = ticketQty(tx);
  type P = { id: number; event_id: number; qty: number; amount: number; items: string };
  // 1. The order token GiveButter handed back in the UTM values (tokens are unique, so this also tells us the event).
  const token = utm(tx, 'content').toLowerCase();
  let order = /^[0-9a-f]{32}$/.test(token)
    ? await DB().prepare(`SELECT id, event_id, qty, amount, items FROM ticket_orders WHERE ${inEvents} AND token = ? AND status = 'pending'`).bind(...evIds, token).first<P>()
    : null;
  // The rest of a short payment: the order is already paid and still owes tickets (paid with its "Pay the rest" link).
  if (!order && /^[0-9a-f]{32}$/.test(token)) {
    const owing = await DB().prepare(`SELECT id FROM ticket_orders WHERE ${inEvents} AND token = ? AND status = 'paid' AND short IS NOT NULL`).bind(...evIds, token).first<{ id: number }>();
    if (owing) {
      const r = await topUpOrder(owing.id, tid, paid);
      if (r.status === 'ok' && r.issued) { const o = await DB().prepare('SELECT token, email FROM ticket_orders WHERE id = ?').bind(owing.id).first<{ token: string; email: string }>(); if (o?.email) await sendTicketEmail(o.token, url.origin); }
      return ok(r.status === 'ok' ? `topped up: ${r.issued} more` : r.status);
    }
  }
  // 2. Otherwise the buyer's newest pending order with the same email (same number of tickets first, if GiveButter says).
  if (!order && email) {
    const { results: pending } = await DB().prepare(`SELECT id, event_id, qty, amount, items FROM ticket_orders WHERE ${inEvents} AND status = 'pending' AND lower(email) = ? AND created_at >= datetime('now', '-3 days') ORDER BY id DESC`)
      .bind(...evIds, email).all<P>();
    order = (qty ? pending.find((p) => p.qty === qty) : pending.find((p) => p.amount <= paid)) ?? pending[0] ?? null;
  }
  const ev = order ? evs.find((e) => e.id === order!.event_id)! : evs.length === 1 ? evs[0] : null;
  let orderId = order?.id;
  if (order) {
    // Tickets the payment covers: what the money pays for (dearest first), never more than ordered (nor more than
    // GiveButter's ticket count, if any). Paying less than the order total drops the tickets it doesn't cover.
    const want = parseItems(order);
    const items = coverItems(want, paid, qty);
    const n = items.reduce((k, i) => k + i.q, 0);
    if (want.length && !n) return ok('payment too small for a ticket');
    if (want.length && (n !== order.qty || paid !== order.amount)) {
      // Tickets the money didn't cover are kept as owed, so the buyer can pay the rest (Bobbie, Dec 17, 2026).
      const owed = minusItems(want, items);
      await DB().prepare('UPDATE ticket_orders SET qty = ?, amount = ?, items = ?, short = ? WHERE id = ?').bind(n, paid, JSON.stringify(items), owed.length ? JSON.stringify(owed) : null, order.id).run();
    }
  }
  if (!orderId) {
    if (!qty) return ok('no tickets in this payment');
    // Bought straight on GiveButter with no order: only safe when the campaign belongs to one event.
    if (!ev) return ok('campaign is shared by several events; no order to match');
    // Only as many tickets as the money covers ("ticket" items could be something else, like raffle tickets), of the
    // event's first ticket type sold online (GiveButter doesn't say which kind).
    const type = (await listTypes(ev.id)).find(soldOnline);
    const n = type ? Math.min(qty, Math.floor(paid / type.price)) : 0;
    if (!n || !type) return ok('payment doesn’t cover a ticket');
    const seller = sellerCode(tx);
    const st = seller ? await studentByCode(seller) : null;
    const name = `${tx.first_name ?? ''} ${tx.last_name ?? ''}`.trim() || email || 'GiveButter buyer';
    // Saved with GiveButter's transaction id (unique), so a second delivery arriving at the same moment can't make a second order.
    const r = await DB().prepare('INSERT OR IGNORE INTO ticket_orders (event_id, token, name, email, phone, qty, amount, seller_id, created_at, items, gb_tid) VALUES (?,?,?,?,?,?,?,?,?,?,?)')
      .bind(ev.id, crypto.randomUUID().replace(/-/g, ''), name, email, String(tx.phone ?? ''), n, paid, st?.id ?? null, nowSql(), JSON.stringify([{ t: type.id, q: n, p: type.price }]), tid).run();
    if (!r.meta.changes) return ok('already done');
    orderId = Number(r.meta.last_row_id);
  }
  const o = await fulfillOrder(orderId, tid);
  await linkGbIds(orderId, [tid, ...(tx.transactions ?? []).map((t) => String(t.id ?? ''))]);
  if (o && 'issued' in o && o.issued && o.token && o.email) await sendTicketEmail(o.token, url.origin);
  return ok();
};
