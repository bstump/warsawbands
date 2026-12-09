/** Password hashing (PBKDF2-SHA256 via WebCrypto) and D1-backed sessions. */
import { env } from 'cloudflare:workers';
import type { AstroCookies } from 'astro';

export const SESSION_COOKIE = 'wb_session';
const ITERATIONS = 100_000;
const SESSION_DAYS = 30;
const enc = new TextEncoder();

const toB64 = (b: ArrayBuffer | Uint8Array) => btoa(String.fromCharCode(...new Uint8Array(b)));
const fromB64 = (s: string) => Uint8Array.from(atob(s), (c) => c.charCodeAt(0));
const toHex = (b: ArrayBuffer) => [...new Uint8Array(b)].map((x) => x.toString(16).padStart(2, '0')).join('');

async function derive(password: string, salt: Uint8Array, iterations: number) {
  const key = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits']);
  return crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, key, 256);
}

function equal(a: Uint8Array, b: Uint8Array) {
  if (a.length !== b.length) return false;
  let d = 0;
  for (let i = 0; i < a.length; i++) d |= a[i] ^ b[i];
  return d === 0;
}

/** Stored format: pbkdf2$<iterations>$<salt b64>$<hash b64> */
export async function hashPassword(password: string) {
  const salt = crypto.getRandomValues(new Uint8Array(16));
  return `pbkdf2$${ITERATIONS}$${toB64(salt)}$${toB64(await derive(password, salt, ITERATIONS))}`;
}

export async function verifyPassword(password: string, stored: string) {
  const [alg, it, salt, hash] = stored.split('$');
  if (alg !== 'pbkdf2' || !it || !salt || !hash) return false;
  const got = new Uint8Array(await derive(password, fromB64(salt), Number(it)));
  return equal(got, fromB64(hash));
}

export const passwordProblem = (p: string) => (p.length < 10 ? 'Use at least 10 characters for the password.' : null);

export const sha256 = async (s: string) => toHex(await crypto.subtle.digest('SHA-256', enc.encode(s)));

export async function createSession(userId: number, cookies: AstroCookies, secure: boolean) {
  const token = toB64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' })[c]!);
  const expires = Math.floor(Date.now() / 1000) + SESSION_DAYS * 86400;
  await env.DB.prepare('INSERT INTO sessions (id, user_id, expires_at) VALUES (?, ?, ?)').bind(await sha256(token), userId, expires).run();
  cookies.set(SESSION_COOKIE, token, { path: '/', httpOnly: true, secure, sameSite: 'lax', maxAge: SESSION_DAYS * 86400 });
}

export async function getSessionUser(cookies: AstroCookies) {
  const token = cookies.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const row = await env.DB.prepare(
    `SELECT u.id, u.email, u.name, u.role FROM sessions s JOIN users u ON u.id = s.user_id WHERE s.id = ? AND s.expires_at > ?`
  ).bind(await sha256(token), Math.floor(Date.now() / 1000)).first<{ id: number; email: string; name: string; role: 'admin' | 'editor' }>();
  return row ?? null;
}

export async function destroySession(cookies: AstroCookies) {
  const token = cookies.get(SESSION_COOKIE)?.value;
  if (token) await env.DB.prepare('DELETE FROM sessions WHERE id = ?').bind(await sha256(token)).run();
  cookies.delete(SESSION_COOKIE, { path: '/' });
}

export async function userCount() {
  return (await env.DB.prepare('SELECT COUNT(*) AS n FROM users').first<{ n: number }>())?.n ?? 0;
}

/** Check an email + password. Failed attempts are slowed down to blunt password guessing. */
export async function login(email: string, password: string) {
  const user = await env.DB.prepare('SELECT id, email, name, password_hash FROM users WHERE email = ? COLLATE NOCASE')
    .bind(email.trim()).first<{ id: number; email: string; name: string; password_hash: string }>();
  // Hash even for unknown emails so response time doesn't reveal which accounts exist.
  const ok = user ? await verifyPassword(password, user.password_hash) : (await hashPassword(password), false);
  if (!ok || !user) {
    await new Promise((r) => setTimeout(r, 800));
    return null;
  }
  await env.DB.prepare('DELETE FROM sessions WHERE expires_at < ?').bind(Math.floor(Date.now() / 1000)).run();
  return { id: user.id, email: user.email, name: user.name };
}

/** Random URL-safe token (for invites). */
export function randomToken() {
  return toB64(crypto.getRandomValues(new Uint8Array(32))).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' })[c]!);
}
