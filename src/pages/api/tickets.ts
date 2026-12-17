/** Public ticket API for buyers: check an order's status, email the tickets again, check a seller code typed in the buy box. */
import type { APIRoute } from 'astro';
import { getOrder, guardedStudentByCode } from '../../lib/tickets';
import { sendTicketEmail } from '../../lib/ticket-mail';
import { overLimit, clientIp } from '../../lib/ratelimit';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const POST: APIRoute = async ({ request, url }) => {
  const b = await request.json().catch(() => ({})) as { action?: string; token?: string; code?: string };
  // A seller code typed in the buy box: whose is it? guardedStudentByCode has its own limits (wrong codes are counted).
  if (b.action === 'seller') {
    const code = String(b.code ?? '').replace(/\D/g, '');
    if (code.length !== 6) return json({ error: 'A seller code is 6 digits.' }, 400);
    const { student, paused } = await guardedStudentByCode(code, request);
    if (paused) return json({ error: 'Too many wrong codes. Try again later, or leave it blank.' }, 429);
    return json({ name: student?.name ?? null });
  }
  if (await overLimit('RL_GUESS', `order:${clientIp(request)}`)) return json({ error: 'Too many tries. Wait a minute.' }, 429);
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
