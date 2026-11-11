import type { APIRoute } from 'astro';
import { listEvents } from '../lib/db';
import { calendar, icsResponse } from '../lib/ics';

/** Subscribable calendar of every published event. */
export const GET: APIRoute = async ({ site, url }) => {
  const events = await listEvents({ when: 'all' });
  return icsResponse(calendar(events, (site ?? url).origin), 'warsaw-bands.ics');
};
