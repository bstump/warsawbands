/** Public ticket API for buyers: check an order's status, email the tickets again. */
import type { APIRoute } from 'astro';
import { getOrder } from '../../lib/tickets';
import { sendTicketEmail } from '../../lib/ticket-mail';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const POST: APIRoute = async ({ request, url }) => {
  const b = await request.json().catch(() => ({})) as { action?: string; token?: string };
  const o = b.token ? await getOrder(String(b.token)) : null;
  if (!o) return json({ error: 'Order not found.' }, 404);
  if (b.action === 'status') return json({ status: o.status });
  if (b.action === 'resend') {
    if (o.status !== 'paid') return json({ error: 'Your tickets are sent once the payment is confirmed.' }, 400);
    return (await sendTicketEmail(o.token, url.origin)) ? json({ ok: true }) : json({ error: 'The email couldn’t be sent right now. Try again later.' }, 502);
  }
  return json({ error: 'Unknown action' }, 400);
};
