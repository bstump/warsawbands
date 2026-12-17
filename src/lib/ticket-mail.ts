/** Email an online order's tickets to the buyer (on payment, and from "Resend"). */
import { sendMail } from './mail';
import { ticketsEmail } from './emails';
import { getOrder, orderTickets, getTicketEvent, mix, money, no4, showCode, shortOf } from './tickets';
import { fmtShort, fmtTime, fmtDow } from './format';

export async function sendTicketEmail(token: string, origin: string) {
  const o = await getOrder(token);
  if (!o || o.status !== 'paid') return false;
  const [e, tix] = await Promise.all([getTicketEvent(o.event_id), orderTickets(o.id)]);
  if (!e) return false;
  const live = tix.filter((t) => !t.void);
  const when = `${fmtDow(e.date)}, ${fmtShort(e.date)}${e.time && !e.time_tbd ? ` · ${fmtTime(e.time, 0)}` : ''}`;
  const owe = shortOf(o);
  const short = owe.qty ? `You paid ${money(o.amount)}, which covers ${live.length} of your ${live.length + owe.qty} tickets. Pay the ${money(owe.amount)} left to get ${owe.qty === 1 ? 'the last one' : `the other ${owe.qty}`}.` : undefined;
  const m = ticketsEmail({
    short,
    origin, event: e.title, when, where: e.location || `${e.city}, ${e.state}`, buyer: o.name, link: `${origin}/tickets/${o.token}`,
    total: money(o.amount), kinds: mix(live.map((t) => t.type_name)),
    tickets: live.map((t) => ({ no: no4(t.no), code: showCode(t.code), qr: `${origin}/tickets/qr/${t.code}.gif`, type: t.type_name ? `${t.type_name}${t.price != null ? ` · ${money(t.price)}` : ''}` : '' })),
  });
  return sendMail({ to: o.email, subject: m.subject, html: m.html, text: m.text, fromName: 'Warsaw Bands Tickets' });
}
