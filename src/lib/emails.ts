/**
 * The site's emails, all in one look (mockups: design canvas page "Emails"):
 * orange header with the logo, a badge and a big headline; white card; black footer.
 * Table layout and inline styles only, since that's what mail apps reliably show.
 */

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);
const FONT = "Archivo, 'Helvetica Neue', Helvetica, Arial, sans-serif";
const DISPLAY = "Anton, Impact, 'Arial Narrow Bold', 'Helvetica Neue', sans-serif";
const LABEL = `margin:0;font-family:${FONT};font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:#b8460f`;

interface Shell {
  origin: string;      // site origin, for the logo
  title: string;       // <title>
  preview: string;     // inbox preview line (hidden in the email)
  badge: string;       // black pill, top right
  kicker: string;      // small line above the headline
  headline: string;
  headlineSize: number;
  body: string;        // HTML for the white card
  footer: string;      // HTML for the black footer
}

function shell(s: Shell) {
  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only">
<title>${esc(s.title)}</title>
<style>@import url('https://fonts.googleapis.com/css2?family=Anton&family=Archivo:wght@400;700;800&display=swap');
@media (max-width:620px){.px{padding-left:20px!important;padding-right:20px!important}.hl{font-size:${Math.round(s.headlineSize * 0.72)}px!important}.outer{padding:14px 8px 22px!important}}</style>
</head>
<body style="margin:0;padding:0;background:#fbefc4">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(s.preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#fbefc4">
<tr><td class="outer" align="center" style="padding:32px 16px 40px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border:3px solid #111111;border-radius:22px;border-collapse:separate;overflow:hidden">
<tr><td class="px" style="background:#e2571a;padding:28px 36px 32px;border-radius:19px 19px 0 0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle"><img src="${s.origin}/logo.png" width="150" height="65" alt="Warsaw Bands" style="display:block;border:0;width:150px;height:auto;color:#ffffff;font-family:${FONT};font-weight:800;font-size:18px"></td>
<td valign="middle" align="right"><span style="display:inline-block;background:#111111;color:#fbefc4;font-family:${FONT};font-weight:800;font-size:12px;letter-spacing:.1em;text-transform:uppercase;padding:8px 14px;border-radius:999px;white-space:nowrap">${esc(s.badge)}</span></td>
</tr></table>
<p style="margin:26px 0 4px;font-family:${FONT};font-weight:800;font-size:14px;letter-spacing:.12em;text-transform:uppercase;color:#111111">${esc(s.kicker)}</p>
<h1 class="hl" style="margin:0;font-family:${DISPLAY};font-weight:400;font-size:${s.headlineSize}px;line-height:1;color:#fbefc4;text-transform:uppercase">${esc(s.headline)}</h1>
</td></tr>
<tr><td class="px" style="padding:30px 36px 34px;font-family:${FONT};color:#111111">
${s.body}
</td></tr>
<tr><td class="px" style="background:#111111;padding:18px 36px;font-family:${FONT};font-size:13px;line-height:1.5;color:#fbefc4;border-radius:0 0 19px 19px">
${s.footer}
</td></tr>
</table>
</td></tr></table>
</body></html>`;
}

const creamBox = (inner: string, size = 17) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:16px"><tr>
<td style="background:#fbefc4;border-radius:14px;padding:20px 22px;font-family:${FONT};font-size:${size}px;line-height:1.55;color:#111111">${inner}</td>
</tr></table>`;

/* ---------- Contact-form message to the band ---------- */

interface ContactMessage {
  dept: string;      // e.g. "Concert Band" or "General Inquiry"
  name: string;
  email: string;
  subject: string;   // may be empty
  message: string;
  origin: string;
  sentAt?: Date;
}

/**
 * Built to stand out in a busy inbox: the sender reads "<visitor> via Warsaw Bands", the subject
 * starts with the group, and the header shows the group name. Reply goes to the visitor.
 */
export function contactEmail(m: ContactMessage) {
  const first = m.name.split(/\s+/)[0] || m.name;
  const topic = m.subject || `Message for ${m.dept}`;
  const when = (m.sentAt ?? new Date()).toLocaleString('en-US', {
    timeZone: 'America/Indiana/Indianapolis', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).replace(/, (\d+:\d+)/, ' at $1');
  const host = new URL(m.origin).host;

  const html = shell({
    origin: m.origin, title: topic, preview: m.message.replace(/\s+/g, ' ').slice(0, 140),
    badge: 'Website message', kicker: 'New message for', headline: m.dept, headlineSize: m.dept.length > 16 ? 44 : 60,
    body: `<p style="${LABEL}">From</p>
<p style="margin:3px 0 0;font-size:18px;font-weight:700">${esc(m.name)}</p>
<p style="margin:2px 0 18px;font-size:15px"><a href="mailto:${esc(m.email)}" style="color:#b8460f">${esc(m.email)}</a></p>
<div style="border-top:2px solid #111111;font-size:0;line-height:0">&nbsp;</div>
<p style="${LABEL};margin-top:20px">Subject</p>
<p style="margin:3px 0 0;font-size:20px;font-weight:800;line-height:1.25">${esc(topic)}</p>
${creamBox(esc(m.message).replace(/\r?\n/g, '<br>'))}
<p style="margin:24px 0 0;text-align:center;font-size:16px;font-weight:700;color:#111111">To answer, just hit Reply. It goes straight to ${esc(first)}.</p>`,
    footer: `Sent from the <b>${esc(m.dept)}</b> contact form on <a href="${m.origin}/contact" style="color:#fbefc4">${esc(host)}</a> &middot; ${esc(when)}<br>
<span style="color:#bbbbbb">This message isn&rsquo;t saved on the website, so keep this email if you need it.</span>`,
  });

  const text = `New message for ${m.dept}\n\nFrom: ${m.name} <${m.email}>\nSubject: ${topic}\n\n${m.message}\n\n—\nHit Reply to answer ${first} directly.\nSent from the ${m.dept} contact form on ${host} · ${when}. This message isn’t saved on the website.`;

  return {
    subject: `${m.dept}: ${topic}`.replace(/[\r\n\t\0]+/g, ' '),
    fromName: `${m.name.replace(/["<>\r\n]/g, '').slice(0, 60)} via Warsaw Bands`,
    html,
    text,
  };
}

/* ---------- Invite to edit / password reset ---------- */

interface Invite {
  reset: boolean;          // true when the person already has an account
  role: 'admin' | 'editor';
  inviter: string;         // who sent it ("" if unknown)
  link: string;
  origin: string;
}

export function inviteEmail(i: Invite) {
  const who = i.inviter || 'A Warsaw Bands admin';
  const roleA = i.role === 'admin' ? 'an admin' : 'an editor';
  const host = new URL(i.origin).host;
  const subject = i.reset ? 'Reset your Warsaw Bands password' : 'You’re invited to edit the Warsaw Bands website';
  const intro = i.reset
    ? `${who} sent you a link to choose a new password for ${host}.`
    : `${who} invited you to help edit ${host} as ${roleA}.`;
  const roleText = i.role === 'admin'
    ? 'Everything editors can do, plus invite people, change who can edit, and update site settings like contact emails.'
    : 'Change text and photos right on the pages, add events and sponsors, and publish your changes when they’re ready.';
  const button = i.reset ? 'Choose a new password' : 'Create your account';

  const html = shell({
    origin: i.origin, title: subject, preview: intro,
    badge: i.reset ? 'Password reset' : 'Site team',
    kicker: i.reset ? 'Choose a' : 'You’re invited to',
    headline: i.reset ? 'New password' : 'Join the site team', headlineSize: 60,
    body: `<p style="margin:0;font-size:18px;line-height:1.5">${esc(intro)}</p>
${i.reset ? '' : creamBox(`<p style="${LABEL};margin-bottom:6px">What ${i.role}s can do</p>${esc(roleText)}`, 16)}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:28px auto 0"><tr>
<td style="background:#e2571a;border:3px solid #111111;border-radius:999px;border-right-width:7px;border-bottom-width:8px">
<a href="${esc(i.link)}" style="display:inline-block;padding:14px 30px;font-family:${FONT};font-weight:800;font-size:17px;color:#111111;text-decoration:none">${button} &rarr;</a>
</td></tr></table>
<p style="margin:14px 0 0;text-align:center;font-size:14px;color:#555555">This link works for 7 days.</p>
<div style="margin-top:22px;border-top:2px solid #111111;font-size:0;line-height:0">&nbsp;</div>
<p style="margin:14px 0 0;font-size:13px;line-height:1.5;color:#555555">Button not working? Copy this link into your browser:<br><a href="${esc(i.link)}" style="color:#b8460f;word-break:break-all">${esc(i.link)}</a></p>`,
    footer: `${i.reset
      ? 'Didn&rsquo;t ask for this? Just ignore this email. Your password won&rsquo;t change.'
      : 'You&rsquo;re getting this because a Warsaw Bands admin entered your email address. Not expecting it? Just ignore this email.'}<br>
<span style="color:#bbbbbb">Warsaw Community High School Bands &middot; ${esc(host)}</span>`,
  });

  const text = `${intro}\n\n${i.reset ? '' : `What ${i.role}s can do: ${roleText}\n\n`}${button} (link works for 7 days):\n${i.link}\n\n${i.reset ? 'Didn’t ask for this? Just ignore this email. Your password won’t change.' : 'Not expecting this? Just ignore this email.'}`;

  return { subject, html, text };
}

/* ---------- Online ticket order ---------- */

interface TicketsMail {
  origin: string;
  event: string;        // "Fish Fry"
  when: string;         // "Fri, Jan 29, 2027 · 4:30 PM"
  where: string;
  buyer: string;
  link: string;         // the buyer's ticket page
  tickets: { no: string; code: string; qr: string; type?: string }[];  // qr = image URL; type = "Adult · $12"
  total: string;
  kinds?: string;       // "2 Adult · 2 Child" when the order has more than one type
  short?: string;       // "You paid $15, which covers 3 of your 4 tickets. Pay the $5 left …" (a short payment)
}

export function ticketsEmail(m: TicketsMail) {
  const first = m.buyer.split(/\s+/)[0] || m.buyer;
  const n = m.tickets.length;
  const subject = `Your ${m.event} tickets`;
  const rows = m.tickets.map((t, i) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:12px;border:2px solid #111111;border-radius:16px;border-collapse:separate"><tr>
<td width="112" style="padding:12px"><img src="${esc(t.qr)}" width="96" height="96" alt="QR code for ticket ${esc(t.no)}" style="display:block;border:0"></td>
<td style="padding:12px 12px 12px 0;font-family:${FONT}"><p style="margin:0;font-size:16px;font-weight:800">${esc(m.event)} &middot; ticket ${i + 1} of ${n}</p>
${t.type ? `<p style="margin:6px 0 0"><span style="display:inline-block;background:#fbefc4;border:2px solid #111111;border-radius:999px;padding:2px 10px;font-size:12px;font-weight:800;letter-spacing:.06em;text-transform:uppercase">${esc(t.type)}</span></p>` : ''}
<p style="margin:4px 0 0;font-family:ui-monospace,Menlo,monospace;font-size:18px;font-weight:800;letter-spacing:.08em">${esc(t.code)}</p>
<p style="margin:2px 0 0;font-size:13px;color:#555555">No. ${esc(t.no)}</p></td></tr></table>`).join('');
  const html = shell({
    origin: m.origin, title: subject, preview: `${n} ${n === 1 ? 'ticket' : 'tickets'} for ${m.event} · ${m.when}`,
    badge: 'Tickets', kicker: `You’re all set, ${first}!`, headline: m.event, headlineSize: m.event.length > 16 ? 44 : 60,
    body: `<p style="margin:0;font-size:18px;line-height:1.5"><b>${m.kinds ? esc(m.kinds) : `${n} ${n === 1 ? 'ticket' : 'tickets'}`}</b> &middot; ${esc(m.total)} paid<br>${esc(m.when)}<br>${esc(m.where)}</p>
${m.short ? `<p style="margin:18px 0 0;background:#fff3d6;border:2px solid #111111;border-radius:14px;padding:12px 14px;font-size:15px;line-height:1.5"><b>${esc(m.short)}</b> <a href="${esc(m.link)}" style="color:#111111;font-weight:800">Pay the rest &rarr;</a></p>` : ''}
<p style="${LABEL};margin-top:22px">Show these at the door</p>
${rows}
<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:26px auto 0"><tr>
<td style="background:#e2571a;border:3px solid #111111;border-radius:999px;border-right-width:7px;border-bottom-width:8px">
<a href="${esc(m.link)}" style="display:inline-block;padding:14px 30px;font-family:${FONT};font-weight:800;font-size:17px;color:#111111;text-decoration:none">Open or print your tickets &rarr;</a>
</td></tr></table>
<p style="margin:16px 0 0;text-align:center;font-size:14px;color:#555555">Each person can show their own ticket, or one phone can show them all. A screenshot works too.</p>`,
    footer: `Thanks for supporting the Warsaw Community High School Bands!<br><span style="color:#bbbbbb">Keep this email: it has your tickets. ${esc(new URL(m.origin).host)}</span>`,
  });
  const text = `You’re all set, ${first}!\n\n${m.kinds || `${n} ${n === 1 ? 'ticket' : 'tickets'}`} for ${m.event} · ${m.total} paid\n${m.when}\n${m.where}\n\n${m.short ? `${m.short} Pay the rest: ${m.link}\n\n` : ''}${m.tickets.map((t, i) => `Ticket ${i + 1} of ${n}: ${t.code} (No. ${t.no}${t.type ? `, ${t.type}` : ''})`).join('\n')}\n\nOpen or print your tickets: ${m.link}\n\nShow them at the door on your phone or printed.`;
  return { subject, html, text };
}
