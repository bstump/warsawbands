import type { APIRoute } from 'astro';
import { getEvent } from '../../lib/db';
import { calendar, icsResponse } from '../../lib/ics';

export const GET: APIRoute = async ({ params, site, url }) => {
  const event = await getEvent(params.slug!);
  if (!event) return new Response('Not found', { status: 404 });
  return icsResponse(calendar([event], (site ?? url).origin), `${event.slug}.ics`, true);
};
