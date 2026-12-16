/* security.txt (RFC 9116): how to report a security problem with the site. Points to the contact form's Website
   contact, because the site shows no email addresses (spam). Expires is always a year out, so it never goes stale. */
import type { APIRoute } from 'astro';

export const GET: APIRoute = ({ url }) => {
  const origin = `https://${url.hostname}`;
  const expires = new Date(Date.now() + 365 * 864e5);
  expires.setUTCHours(0, 0, 0, 0);
  const body = [
    `Contact: ${origin}/contact?to=website`,
    `Expires: ${expires.toISOString().replace('.000Z', 'Z')}`,
    'Preferred-Languages: en',
    `Canonical: ${origin}/.well-known/security.txt`,
    '',
  ].join('\n');
  return new Response(body, { headers: { 'content-type': 'text/plain; charset=utf-8', 'cache-control': 'public, max-age=86400' } });
};
