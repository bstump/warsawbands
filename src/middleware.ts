import { defineMiddleware } from 'astro:middleware';
import { getSessionUser, userCount, SESSION_COOKIE } from './lib/auth';

const OPEN = new Set(['/admin/login', '/admin/setup']);

export const onRequest = defineMiddleware(async (ctx, next) => {
  const path = ctx.url.pathname.replace(/\/+$/, '') || '/';
  const isAdmin = path === '/admin' || path.startsWith('/admin/');
  const isAdminApi = path.startsWith('/api/admin/');

  ctx.locals.user = ctx.cookies.has(SESSION_COOKIE) ? await getSessionUser(ctx.cookies) : null;

  if (!isAdmin && !isAdminApi) return next();

  if (path === '/admin/setup' && (await userCount()) > 0) return ctx.redirect('/admin/login');
  if (!OPEN.has(path) && !ctx.locals.user) {
    if (isAdminApi) {
      return new Response(JSON.stringify({ error: 'Not signed in' }), { status: 401, headers: { 'content-type': 'application/json' } });
    }
    if ((await userCount()) === 0) return ctx.redirect('/admin/setup');
    return ctx.redirect(`/admin/login?next=${encodeURIComponent(ctx.url.pathname + ctx.url.search)}`);
  }
  const res = await next();
  res.headers.set('Cache-Control', 'no-store');
  res.headers.set('X-Robots-Tag', 'noindex');
  return res;
});
