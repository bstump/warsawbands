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

/*
 * Exact counts of wrong guesses, kept in D1 (the rate-limit bindings above are approximate and let bursts through).
 * Seller codes are only 6 digits, so: at most 15 wrong codes per visitor and 150 across the whole site in 15 minutes.
 */
const WINDOW = 15 * 60;
const MAX: Record<'seller', { ip: number; all: number }> = { seller: { ip: 15, all: 150 } };
const nowS = () => Math.floor(Date.now() / 1000);

/** True when guessing is paused for this visitor (or for everyone, during an attack). */
export async function guessingPaused(kind: 'seller', ip: string) {
  const since = nowS() - WINDOW;
  const r = await env.DB.prepare('SELECT (SELECT COUNT(*) FROM guard_fails WHERE kind = ?1 AND ip = ?2 AND at > ?3) AS mine, (SELECT COUNT(*) FROM guard_fails WHERE kind = ?1 AND at > ?3) AS everyone')
    .bind(kind, ip, since).first<{ mine: number; everyone: number }>();
  return !!r && (r.mine >= MAX[kind].ip || r.everyone >= MAX[kind].all);
}
/** Count a wrong guess (and now and then clear out old ones). */
export async function noteWrongGuess(kind: 'seller', ip: string) {
  await env.DB.prepare('INSERT INTO guard_fails (kind, ip, at) VALUES (?, ?, ?)').bind(kind, ip, nowS()).run();
  if (Math.random() < 0.05) await env.DB.prepare('DELETE FROM guard_fails WHERE at < ?').bind(nowS() - 86400).run();
}
