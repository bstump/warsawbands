/** Door scanner API (editors). GET ?event=ID → the whole list (the phone keeps a copy for offline). POST → check a ticket in. */
import type { APIRoute } from 'astro';
import { doorList, checkIn } from '../../lib/tickets';

const json = (b: unknown, status = 200) => new Response(JSON.stringify(b), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });

export const GET: APIRoute = async ({ url, locals }) => {
  if (!locals.user) return json({ error: 'Sign in again to use the scanner.' }, 401);
  const id = Number(url.searchParams.get('event'));
  return json({ at: new Date().toISOString(), tickets: await doorList(id) });
};

export const POST: APIRoute = async ({ request, locals }) => {
  if (!locals.user) return json({ error: 'Sign in again to use the scanner.' }, 401);
  const b = await request.json().catch(() => ({})) as { event?: number; code?: string; force?: boolean; at?: string };
  const at = b.at && /^\d{4}-\d\d-\d\dT/.test(b.at) ? new Date(b.at).toISOString().replace('T', ' ').slice(0, 19) : undefined;
  return json(await checkIn(Number(b.event), String(b.code ?? ''), { force: !!b.force, at }));
};
