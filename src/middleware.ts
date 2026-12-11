import { defineMiddleware } from 'astro:middleware';
import { getSessionUser, userCount, SESSION_COOKIE } from './lib/auth';

/** Pages under /admin anyone may open. Everything else there, and the editing APIs, needs a signed-in editor. */
const OPEN = new Set(['/admin/login', '/admin/setup', '/admin/invite']);

export const onRequest = defineMiddleware(async (ctx, next) => {
  // www.warsawbands.org → warsawbands.org, keeping the path.
  if (ctx.url.hostname.startsWith('www.')) {
    const to = new URL(ctx.url);
    to.hostname = to.hostname.slice(4);
    return Response.redirect(to.href, 301);
  }

  const path = ctx.url.pathname.replace(/\/+$/, '') || '/';
  const isAdmin = path === '/admin' || path.startsWith('/admin/');
  const isApi = path.startsWith('/api/admin/') || path.startsWith('/api/edit');

  ctx.locals.user = ctx.cookies.has(SESSION_COOKIE) ? await getSessionUser(ctx.cookies) : null;

  if (isAdmin || isApi) {
    if (path === '/admin/setup' && (await userCount()) > 0) return ctx.redirect('/admin/login');
    if (!OPEN.has(path) && !ctx.locals.user) {
      if (isApi) return new Response(JSON.stringify({ error: 'You’re signed out. Sign in again to keep editing.' }), { status: 401, headers: { 'content-type': 'application/json' } });
      if ((await userCount()) === 0) return ctx.redirect('/admin/setup');
      return ctx.redirect(`/admin/login?next=${encodeURIComponent(ctx.url.pathname + ctx.url.search)}`);
    }
    // Editing happens on the pages themselves now; /admin just sends editors to the home page.
    if (path === '/admin') return ctx.redirect('/');
  }

  const res = await next();
  try {
    // No other site may show our pages in a frame (editors click Publish/Delete on the real pages), no plugins,
    // no <base> tricks; browsers must stick to https and the declared file types.
    const csp = "frame-ancestors 'none'; object-src 'none'; base-uri 'self'";
    const own = res.headers.get('Content-Security-Policy'); // e.g. uploaded SVGs are sandboxed (media/[...key].ts)
    res.headers.set('Content-Security-Policy', own ? `${own}; ${csp}` : csp);
    res.headers.set('X-Frame-Options', 'DENY');
    res.headers.set('X-Content-Type-Options', 'nosniff');
    res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
    if (ctx.url.protocol === 'https:') res.headers.set('Strict-Transport-Security', 'max-age=31536000');
  } catch { /* some responses (e.g. Response.redirect) have read-only headers */ }
  if (ctx.locals.user || isAdmin || isApi) {
    res.headers.set('Cache-Control', 'private, no-store');
    res.headers.set('X-Robots-Tag', 'noindex');
  }
  return res;
});
