/** Every ticket for an event as a spreadsheet (CSV). Editors only. */
import type { APIRoute } from 'astro';
import { getTicketEventBySlug, listAllTickets, no4, showCode } from '../../../lib/tickets';

const dollars = (c: number | null) => (c == null ? '' : (c / 100).toFixed(2));

// Text that starts like a formula (=, +, -, @) gets a leading ' so Excel or Sheets shows it instead of running it.
const cell = (v: unknown) => { let s = String(v ?? ''); if (/^[=+\-@\t\r]/.test(s)) s = `'${s}`; return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s; };
export const GET: APIRoute = async ({ params, locals, redirect }) => {
  if (!locals.user) return redirect('/admin/login');
  const e = await getTicketEventBySlug(params.slug!);
  if (!e) return new Response('Not found', { status: 404 });
  const rows = await listAllTickets(e.id);
  const head = ['No.', 'Code', 'Status', 'Type', 'Price', 'Buyer', 'Phone / email', 'Paid by', 'Source', 'Block', 'Student', 'Sold', 'Issued (UTC)', 'Checked in (UTC)'];
  const lines = rows.map((t) => [no4(t.no), showCode(t.code), t.void ? 'Void' : t.checked_in_at ? 'Checked in' : t.sold_at ? 'Sold' : 'With student', t.type_name ?? '', dollars(t.price), t.buyer_name, t.buyer_contact, t.paid_by ?? '', t.order_id ? 'Online' : 'Printed', t.letter ?? '', t.seller ?? '', t.sold_at ?? '', t.issued_at, t.checked_in_at ?? ''].map(cell).join(','));
  return new Response([head.join(','), ...lines].join('\r\n'), { headers: { 'content-type': 'text/csv; charset=utf-8', 'content-disposition': `attachment; filename="${e.slug}-tickets.csv"`, 'cache-control': 'private, no-store' } });
};
