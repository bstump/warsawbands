/** QR code image for a ticket, for emails (mail apps don't show inline SVG). */
import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import qrcode from 'qrcode-generator';
import { cleanCode } from '../../../lib/tickets';

export const GET: APIRoute = async ({ params }) => {
  const code = cleanCode(params.code ?? '');
  if (!(await env.DB.prepare('SELECT 1 FROM tickets WHERE code = ?').bind(code).first())) return new Response('Not found', { status: 404 });
  const q = qrcode(0, 'M'); q.addData(code); q.make();
  const b64 = q.createDataURL(6, 12).split(',')[1];
  const bytes = Uint8Array.from(atob(b64), (c) => c.charCodeAt(0));
  return new Response(bytes, { headers: { 'content-type': 'image/gif', 'cache-control': 'public, max-age=31536000, immutable' } });
};
