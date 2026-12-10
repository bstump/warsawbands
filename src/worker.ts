/**
 * Worker entry: Astro serves every request; the hourly cron (wrangler.jsonc "triggers")
 * pulls new and changed events from the ParentSquare calendar.
 */
import { handle } from '@astrojs/cloudflare/handler';
import { getCalendarSettings, syncCalendar } from './lib/calendar-sync';

export default {
  fetch: handle,
  async scheduled(_controller, _env, ctx) {
    ctx.waitUntil((async () => {
      if (!(await getCalendarSettings()).feed_url) return;
      try { await syncCalendar(); } catch (e) { console.error('Calendar sync failed', e); }
    })());
  },
} satisfies ExportedHandler<Env>;
