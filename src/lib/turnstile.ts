/**
 * Cloudflare Turnstile (invisible) on the contact form.
 * TURNSTILE_SITE_KEY is a plain var in wrangler.jsonc (it's public, it goes in the page);
 * TURNSTILE_SECRET_KEY is a Worker secret. Without the secret the check is skipped, so the form
 * keeps working until it's set. Locally, .dev.vars holds Cloudflare's always-pass test keys.
 */
import { env } from 'cloudflare:workers';

const e = env as unknown as { TURNSTILE_SITE_KEY?: string; TURNSTILE_SECRET_KEY?: string };

/** The site key to put in the page, or '' when Turnstile isn't set up (no secret = no widget). */
export function turnstileSiteKey(): string {
  return e.TURNSTILE_SECRET_KEY && e.TURNSTILE_SITE_KEY ? e.TURNSTILE_SITE_KEY : '';
}

/** true when the visitor passed (or Turnstile isn't set up). */
export async function turnstileOk(token: string, ip: string): Promise<boolean> {
  if (!e.TURNSTILE_SECRET_KEY || !e.TURNSTILE_SITE_KEY) return true;
  if (!token || token.length > 2048) return false;
  try {
    const body = new FormData();
    body.append('secret', e.TURNSTILE_SECRET_KEY);
    body.append('response', token);
    if (ip && ip !== 'local') body.append('remoteip', ip);
    const r = await fetch('https://challenges.cloudflare.com/turnstile/v0/siteverify', { method: 'POST', body });
    const j = await r.json() as { success?: boolean; action?: string };
    return j.success === true && (!j.action || j.action === 'contact');
  } catch {
    return false;
  }
}
