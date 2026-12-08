/**
 * Email via Cloudflare Email Sending. Needs the `EMAIL` send_email binding and the EMAIL_FROM variable
 * (see README). When either is missing, sending is skipped and the message is still saved.
 */
import { env } from 'cloudflare:workers';

interface Addr { email: string; name?: string }
interface Mail { to: string; subject: string; text: string; html?: string; replyTo?: Addr }

export function mailReady() {
  const e = env as unknown as Record<string, unknown>;
  return !!(e.EMAIL && e.EMAIL_FROM);
}

/** Returns true when the email was handed to Cloudflare. Never throws. */
export async function sendMail(m: Mail) {
  const e = env as unknown as { EMAIL?: { send: (msg: unknown) => Promise<unknown> }; EMAIL_FROM?: string };
  if (!e.EMAIL || !e.EMAIL_FROM) return false;
  try {
    await e.EMAIL.send({
      to: m.to, from: { email: e.EMAIL_FROM, name: 'Warsaw Bands website' },
      ...(m.replyTo ? { replyTo: m.replyTo } : {}),
      subject: m.subject, text: m.text, ...(m.html ? { html: m.html } : {}),
    });
    return true;
  } catch (err) {
    console.error('Email failed', err);
    return false;
  }
}

export async function saveMessage(m: { department: string; name: string; email: string; subject: string; body: string }) {
  await env.DB.prepare('INSERT INTO messages (department, name, email, subject, body) VALUES (?, ?, ?, ?, ?)')
    .bind(m.department, m.name, m.email, m.subject, m.body).run();
}
