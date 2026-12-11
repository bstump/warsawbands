/**
 * Rate limits (Cloudflare Workers rate-limiting bindings, set in wrangler.jsonc → "ratelimits").
 * - RL_GUESS: guessing codes (student seller codes, sign-in passwords): 10 a minute per visitor.
 * - RL_FORM:  forms that save something or send email (checkout, contact, "email my tickets again"): 6 a minute per key.
 * Counts are kept per Cloudflare location and are approximate, which is fine for slowing down guessing and spam.
 * When a binding is missing (an old config), nothing is limited.
 */
import { env } from 'cloudflare:workers';

type Limiter = { limit(o: { key: string }): Promise<{ success: boolean }> };
type Kind = 'RL_GUESS' | 'RL_FORM';

/** The visitor's IP address (Cloudflare sets cf-connecting-ip). */
export const clientIp = (req: Request) => req.headers.get('cf-connecting-ip') ?? req.headers.get('x-forwarded-for')?.split(',')[0].trim() ?? 'local';

/** True when `key` has gone over the limit and the request should be refused. */
export async function overLimit(kind: Kind, key: string) {
  const rl = (env as unknown as Record<string, Limiter | undefined>)[kind];
  if (!rl) return false;
  try { return !(await rl.limit({ key: `${kind}:${key}` })).success; } catch { return false; }
}
