/**
 * The email the band gets for each contact-form message. Built to stand out in a busy inbox:
 * the sender reads "<visitor> via Warsaw Bands", the subject starts with the group, and the body
 * has an orange header with the group name. Mockup: design canvas page "Emails".
 * Table layout and inline styles only, since that's what mail apps reliably show.
 */
interface ContactMessage {
  dept: string;      // e.g. "Concert Band" or "General Inquiry"
  name: string;
  email: string;
  subject: string;   // may be empty
  message: string;
  origin: string;    // site origin, for the logo and footer link
  sentAt?: Date;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!);

export function contactEmail(m: ContactMessage) {
  const first = m.name.split(/\s+/)[0] || m.name;
  const topic = m.subject || `Message for ${m.dept}`;
  const when = (m.sentAt ?? new Date()).toLocaleString('en-US', {
    timeZone: 'America/Indiana/Indianapolis', weekday: 'short', month: 'short', day: 'numeric', hour: 'numeric', minute: '2-digit',
  }).replace(/, (\d+:\d+)/, ' at $1');
  const host = new URL(m.origin).host;
  const mailto = `mailto:${encodeURIComponent(m.email)}?subject=${encodeURIComponent(`Re: ${topic}`)}`;
  const preview = m.message.replace(/\s+/g, ' ').slice(0, 140);
  const deptSize = m.dept.length > 16 ? 44 : 60;
  const font = "Archivo, 'Helvetica Neue', Helvetica, Arial, sans-serif";
  const display = "Anton, Impact, 'Arial Narrow Bold', 'Helvetica Neue', sans-serif";
  const label = `margin:0;font-family:${font};font-size:11px;font-weight:800;letter-spacing:.12em;text-transform:uppercase;color:#b8460f`;

  const html = `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="color-scheme" content="light only"><meta name="supported-color-schemes" content="light only">
<title>${esc(topic)}</title>
<style>@import url('https://fonts.googleapis.com/css2?family=Anton&family=Archivo:wght@400;700;800&display=swap');
@media (max-width:620px){.px{padding-left:20px!important;padding-right:20px!important}.dept{font-size:${Math.round(deptSize * 0.72)}px!important}.outer{padding:14px 8px 22px!important}}</style>
</head>
<body style="margin:0;padding:0;background:#fbefc4">
<div style="display:none;max-height:0;overflow:hidden;opacity:0">${esc(preview)}</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#fbefc4">
<tr><td class="outer" align="center" style="padding:32px 16px 40px">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:600px;background:#ffffff;border:3px solid #111111;border-radius:22px;border-collapse:separate;overflow:hidden">
<tr><td class="px" style="background:#e2571a;padding:28px 36px 32px;border-radius:19px 19px 0 0">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0"><tr>
<td valign="middle"><img src="${m.origin}/logo.png" width="150" height="65" alt="Warsaw Bands" style="display:block;border:0;width:150px;height:auto;color:#ffffff;font-family:${font};font-weight:800;font-size:18px"></td>
<td valign="middle" align="right"><span style="display:inline-block;background:#111111;color:#fbefc4;font-family:${font};font-weight:800;font-size:12px;letter-spacing:.1em;text-transform:uppercase;padding:8px 14px;border-radius:999px;white-space:nowrap">Website message</span></td>
</tr></table>
<p style="margin:26px 0 4px;font-family:${font};font-weight:800;font-size:14px;letter-spacing:.12em;text-transform:uppercase;color:#111111">New message for</p>
<h1 class="dept" style="margin:0;font-family:${display};font-weight:400;font-size:${deptSize}px;line-height:1;color:#fbefc4;text-transform:uppercase">${esc(m.dept)}</h1>
</td></tr>
<tr><td class="px" style="padding:30px 36px 34px;font-family:${font};color:#111111">
<p style="${label}">From</p>
<p style="margin:3px 0 0;font-size:18px;font-weight:700">${esc(m.name)}</p>
<p style="margin:2px 0 18px;font-size:15px"><a href="mailto:${esc(m.email)}" style="color:#b8460f">${esc(m.email)}</a></p>
<div style="border-top:2px solid #111111;font-size:0;line-height:0">&nbsp;</div>
<p style="${label};margin-top:20px">Subject</p>
<p style="margin:3px 0 0;font-size:20px;font-weight:800;line-height:1.25">${esc(topic)}</p>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="margin-top:16px"><tr>
<td style="background:#fbefc4;border-radius:14px;padding:20px 22px;font-family:${font};font-size:17px;line-height:1.55;color:#111111">${esc(m.message).replace(/\r?\n/g, '<br>')}</td>
</tr></table>
<table role="presentation" cellpadding="0" cellspacing="0" border="0" align="center" style="margin:28px auto 0"><tr>
<td style="background:#111111;border-radius:999px;border-right:4px solid #e2571a;border-bottom:4px solid #e2571a">
<a href="${mailto}" style="display:inline-block;padding:15px 30px;font-family:${font};font-weight:800;font-size:17px;color:#fbefc4;text-decoration:none">Reply to ${esc(first)} &rarr;</a>
</td></tr></table>
<p style="margin:12px 0 0;text-align:center;font-size:14px;color:#555555">Or just hit Reply. Your answer goes straight to ${esc(first)}.</p>
</td></tr>
<tr><td class="px" style="background:#111111;padding:18px 36px;font-family:${font};font-size:13px;line-height:1.5;color:#fbefc4;border-radius:0 0 19px 19px">
Sent from the <b>${esc(m.dept)}</b> contact form on <a href="${m.origin}/contact" style="color:#fbefc4">${esc(host)}</a> &middot; ${esc(when)}<br>
<span style="color:#bbbbbb">This message isn&rsquo;t saved on the website, so keep this email if you need it.</span>
</td></tr>
</table>
</td></tr></table>
</body></html>`;

  const text = `New message for ${m.dept}\n\nFrom: ${m.name} <${m.email}>\nSubject: ${topic}\n\n${m.message}\n\n—\nHit Reply to answer ${first} directly.\nSent from the ${m.dept} contact form on ${host} · ${when}. This message isn’t saved on the website.`;

  return {
    subject: `${m.dept}: ${topic}`,
    fromName: `${m.name.replace(/["<>\r\n]/g, '').slice(0, 60)} via Warsaw Bands`,
    html,
    text,
  };
}
