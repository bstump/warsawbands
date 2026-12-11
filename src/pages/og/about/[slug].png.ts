import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { getPage } from '../../../lib/db';
import { ogVersion, ogCardHtml, renderOgPng } from '../../../lib/og';

/**
 * The link-preview image for a lineup page. Served from R2 when it has already been drawn for the
 * page's current title, summary and photo; otherwise drawn now, stored, and older versions removed.
 */
export const GET: APIRoute = async ({ params, url, locals }) => {
  const page = await getPage('about', params.slug ?? '');
  if (!page) return new Response('Not found', { status: 404 });

  const v = await ogVersion(page);
  const prefix = `og/about/${page.slug}-`;
  const key = `${prefix}${v}.png`;
  const headers = {
    'content-type': 'image/png',
    'cache-control': 'public, max-age=86400',
    'x-content-type-options': 'nosniff',
  };

  const stored = await env.MEDIA.get(key);
  if (stored) return new Response(stored.body, { headers });

  try {
    const png = await renderOgPng(await ogCardHtml(page, url.origin));
    await env.MEDIA.put(key, png, { httpMetadata: { contentType: 'image/png' } });
    // Remove images drawn for this page's earlier title, summary or photo.
    locals.cfContext?.waitUntil?.(
      env.MEDIA.list({ prefix }).then(({ objects }) => {
        // Only this page's own images (og/about/pep-band-<hash>.png, not pep-band-2's).
        const mine = new RegExp(`^og/about/${page.slug.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}-[0-9a-f]+\\.png$`);
        const old = objects.map((o) => o.key).filter((k) => k !== key && mine.test(k));
        return old.length ? env.MEDIA.delete(old) : undefined;
      }),
    );
    return new Response(png, { headers });
  } catch (err) {
    // Browser Rendering unavailable (e.g. over the daily limit): fall back to the header photo or logo.
    console.error('OG image render failed', page.slug, err);
    return new Response(null, {
      status: 302,
      headers: { location: new URL(page.hero_image || '/logo.png', url.origin).href, 'cache-control': 'no-store' },
    });
  }
};
