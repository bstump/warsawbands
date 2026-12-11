/**
 * GiveButter webhook (GiveButter dashboard → Settings → Integrations → Webhooks; events: transaction.succeeded, refund.created).
 * GiveButter sends the webhook's signing secret in a `Signature` header; it must match GIVEBUTTER_WEBHOOK_SECRET.
 *
 * transaction.succeeded → find the event by campaign code, match the buyer's pending order (same email; checkout saved it
 * with the seller code), mark it paid, issue the tickets and email them. A payment with no pending order (someone bought
 * straight on GiveButter) still gets tickets, from the transaction's own details.
 * refund.created → the order's tickets stop working.
 */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { fulfillOrder, refundOrder, studentByCode, nowSql } from '../../lib/tickets';
import { sendTicketEmail } from '../../lib/ticket-mail';

const DB = () => env.DB;
const ok = (note = 'ok') => new Response(note, { status: 200 });

function sameSecret(a: string, b: string) {
  if (!a || !b || a.length !== b.length) return false;
  let d = 0; for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i);
  return d === 0;
}

interface LineItem { type?: string; subtype?: string; description?: string; quantity?: number; price?: number; total?: number }
interface Tx {
  id: string | number; campaign_code?: string; campaign_id?: number; first_name?: string; last_name?: string; email?: string; phone?: string;
  amount?: number; transactions?: { line_items?: LineItem[] }[]; line_items?: LineItem[];
  custom_fields?: { title?: string; value?: unknown }[]; utm_parameters?: unknown;
}

/** Tickets bought, from the line items (anything typed or described as a ticket). */
function ticketQty(tx: Tx) {
  const items = [...(tx.line_items ?? []), ...(tx.transactions ?? []).flatMap((t) => t.line_items ?? [])];
  return items.filter((i) => /ticket/i.test(`${i.type ?? ''} ${i.subtype ?? ''} ${i.description ?? ''}`)).reduce((n, i) => n + (Number(i.quantity) || 1), 0);
}
/** A seller code from a custom question (e.g. "Student seller code") or a utm_content like "482917". */
function sellerCode(tx: Tx) {
  for (const f of tx.custom_fields ?? []) if (/seller|student/i.test(f.title ?? '')) { const d = String(f.value ?? '').replace(/\D/g, ''); if (d.length === 6) return d; }
  const m = JSON.stringify(tx.utm_parameters ?? '').match(/utm_content[^0-9]{0,6}(\d{6})/);
  return m?.[1] ?? null;
}

export const POST: APIRoute = async ({ request, url }) => {
  const secret = (env as unknown as { GIVEBUTTER_WEBHOOK_SECRET?: string }).GIVEBUTTER_WEBHOOK_SECRET ?? '';
  if (!secret) return new Response('Webhook secret not set', { status: 503 });
  if (!sameSecret(request.headers.get('Signature') ?? request.headers.get('signature') ?? '', secret)) return new Response('Bad signature', { status: 401 });
  const body = await request.json().catch(() => null) as { event?: string; data?: any } | null;
  if (!body?.event || !body.data) return new Response('Bad request', { status: 400 });

  if (body.event === 'refund.created') {
    const tid = String(body.data.transaction_id ?? '');
    if (tid) await refundOrder(tid);
    return ok();
  }
  if (body.event !== 'transaction.succeeded') return ok('ignored');

  const tx = body.data as Tx;
  const tid = String(tx.id);
  if (await DB().prepare('SELECT 1 FROM ticket_orders WHERE gb_tid = ?').bind(tid).first()) return ok('already done');
  const code = String(tx.campaign_code ?? '').toLowerCase();
  const ev = code ? await DB().prepare('SELECT id, tix_price FROM events WHERE lower(gb_code) = ?').bind(code).first<{ id: number; tix_price: number }>() : null;
  if (!ev) return ok('not a ticket campaign');

  const email = String(tx.email ?? '').trim().toLowerCase();
  const qty = ticketQty(tx);
  // The buyer's pending order from our checkout: same email, newest first, preferring the same number of tickets.
  const { results: pending } = await DB().prepare(`SELECT id, qty FROM ticket_orders WHERE event_id = ? AND status = 'pending' AND lower(email) = ? AND created_at >= datetime('now', '-3 days') ORDER BY id DESC`)
    .bind(ev.id, email).all<{ id: number; qty: number }>();
  let orderId = (pending.find((p) => !qty || p.qty === qty) ?? pending[0])?.id;

  if (orderId && qty && pending.find((p) => p.id === orderId)!.qty !== qty) {
    // They changed the number on GiveButter: GiveButter's count wins.
    await DB().prepare('UPDATE ticket_orders SET qty = ?, amount = ? WHERE id = ?').bind(qty, qty * ev.tix_price, orderId).run();
  }
  if (!orderId) {
    if (!qty) return ok('no tickets in this payment');
    const seller = sellerCode(tx);
    const st = seller ? await studentByCode(seller) : null;
    const name = `${tx.first_name ?? ''} ${tx.last_name ?? ''}`.trim() || email || 'GiveButter buyer';
    const r = await DB().prepare('INSERT INTO ticket_orders (event_id, token, name, email, phone, qty, amount, seller_id, created_at) VALUES (?,?,?,?,?,?,?,?,?)')
      .bind(ev.id, crypto.randomUUID().replace(/-/g, ''), name, email, String(tx.phone ?? ''), qty, Math.round(Number(tx.amount ?? 0) * 100) || qty * ev.tix_price, st?.id ?? null, nowSql()).run();
    orderId = Number(r.meta.last_row_id);
  }
  const o = await fulfillOrder(orderId, tid);
  if (o?.token && email) await sendTicketEmail(o.token, url.origin);
  return ok();
};
