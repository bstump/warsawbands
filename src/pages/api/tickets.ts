/** Public ticket API for buyers: check an order's status, email the tickets again. */
import type { APIRoute } from 'astro';
import { getOrder } from '../../lib/tickets';
import { sendTicketEmail } from '../../lib/ticket-mail';
import { overLimit, clientIp } from '../../lib/ratelimit';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const POST: APIRoute = async ({ request, url }) => {
  if (await overLimit('RL_GUESS', `order:${clientIp(request)}`)) return json({ error: 'Too many tries. Wait a minute.' }, 429);
  const b = await request.json().catch(() => ({})) as { action?: string; token?: string };
  const o = b.token ? await getOrder(String(b.token)) : null;
  if (!o) return json({ error: 'Order not found.' }, 404);
  if (b.action === 'status') return json({ status: o.status });
  if (b.action === 'resend') {
    if (o.status !== 'paid') return json({ error: 'Your tickets are sent once the payment is confirmed.' }, 400);
    if (await overLimit('RL_FORM', `resend:${o.id}`)) return json({ error: 'We just sent them. Check your inbox (and spam folder), or try again in a minute.' }, 429);
    return (await sendTicketEmail(o.token, url.origin)) ? json({ ok: true }) : json({ error: 'The email couldn’t be sent right now. Try again later.' }, 502);
  }
  return json({ error: 'Unknown action' }, 400);
};
