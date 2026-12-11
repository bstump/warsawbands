/** iCalendar output for the calendar feed and per-event "Add to calendar". */
import type { EventRow } from './db';
import { excerpt } from './format';

const TZ = 'America/Indiana/Indianapolis';
const VTIMEZONE = [
  'BEGIN:VTIMEZONE', `TZID:${TZ}`,
  'BEGIN:DAYLIGHT', 'TZOFFSETFROM:-0500', 'TZOFFSETTO:-0400', 'TZNAME:EDT', 'DTSTART:19700308T020000', 'RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU', 'END:DAYLIGHT',
  'BEGIN:STANDARD', 'TZOFFSETFROM:-0400', 'TZOFFSETTO:-0500', 'TZNAME:EST', 'DTSTART:19701101T020000', 'RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU', 'END:STANDARD',
  'END:VTIMEZONE',
];

const esc = (s: string) => s.replace(/\\/g, '\\\\').replace(/\r\n?|\n/g, '\\n').replace(/[\u0000-\u0008\u000b-\u001f\u007f]/g, '').replace(/[,;]/g, (c) => `\\${c}`);
/** Lines longer than 75 octets must be folded. */
const fold = (line: string) => {
  const out: string[] = []; let cur = '';
  for (const ch of line) {
    if (new TextEncoder().encode(cur + ch).length > 74) { out.push(cur); cur = ' ' + ch; } else cur += ch;
  }
  out.push(cur); return out.join('\r\n');
};
const ymd = (d: string) => d.replace(/-/g, '');
const nextDay = (d: string) => { const x = new Date(`${d}T12:00:00Z`); x.setUTCDate(x.getUTCDate() + 1); return x.toISOString().slice(0, 10); };

function vevent(e: EventRow, origin: string) {
  const url = `${origin}/events/${e.slug}`;
  const lines = ['BEGIN:VEVENT', `UID:event-${e.id}@warsawbands.org`, `DTSTAMP:${new Date().toISOString().replace(/[-:]/g, '').slice(0, 15)}Z`];
  if (e.time_tbd || !e.time) {
    lines.push(`DTSTART;VALUE=DATE:${ymd(e.date)}`, `DTEND;VALUE=DATE:${ymd(nextDay(e.date))}`);
  } else {
    const [h, m] = e.time.split(':').map(Number);
    const endH = Math.min(h + 2, 23);
    lines.push(`DTSTART;TZID=${TZ}:${ymd(e.date)}T${String(h).padStart(2, '0')}${String(m).padStart(2, '0')}00`,
      `DTEND;TZID=${TZ}:${ymd(e.date)}T${String(endH).padStart(2, '0')}${String(m).padStart(2, '0')}00`);
  }
  lines.push(`SUMMARY:${esc(e.title)}`, `LOCATION:${esc(e.location || `${e.city}, ${e.state}`)}`,
    `DESCRIPTION:${esc(`${excerpt(e.body, 600)}${e.time_tbd ? '\n\nTime to be announced.' : ''}\n\n${url}`)}`, `URL:${url}`, 'END:VEVENT');
  return lines;
}

export function calendar(events: EventRow[], origin: string, name = 'Warsaw Bands') {
  const lines = ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//Warsaw Bands//warsawbands.org//EN', 'CALSCALE:GREGORIAN', 'METHOD:PUBLISH',
    `X-WR-CALNAME:${esc(name)}`, `X-WR-TIMEZONE:${TZ}`, 'REFRESH-INTERVAL;VALUE=DURATION:PT6H', ...VTIMEZONE,
    ...events.flatMap((e) => vevent(e, origin)), 'END:VCALENDAR'];
  return lines.map(fold).join('\r\n') + '\r\n';
}

export function icsResponse(body: string, filename: string, download = false) {
  return new Response(body, {
    headers: {
      'Content-Type': 'text/calendar; charset=utf-8',
      'Content-Disposition': `${download ? 'attachment' : 'inline'}; filename="${filename}"`,
      'Cache-Control': 'public, max-age=900',
    },
  });
}

/** Google Calendar "add event" link. */
export function googleLink(e: EventRow, origin: string) {
  const dates = e.time_tbd || !e.time
    ? `${ymd(e.date)}/${ymd(nextDay(e.date))}`
    : (() => { const [h, m] = e.time!.split(':').map(Number); const p = (n: number) => String(n).padStart(2, '0');
      return `${ymd(e.date)}T${p(h)}${p(m)}00/${ymd(e.date)}T${p(Math.min(h + 2, 23))}${p(m)}00`; })();
  const q = new URLSearchParams({ action: 'TEMPLATE', text: e.title, dates, ctz: TZ, location: e.location || `${e.city}, ${e.state}`, details: `${excerpt(e.body, 300)}\n\n${origin}/events/${e.slug}` });
  return `https://calendar.google.com/calendar/render?${q}`;
}
