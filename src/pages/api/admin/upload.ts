import type { APIRoute } from 'astro';
import { env } from 'cloudflare:workers';
import { slugify } from '../../../lib/format';

const TYPES: Record<string, string> = {
  'image/jpeg': 'jpg', 'image/png': 'png', 'image/webp': 'webp', 'image/gif': 'gif', 'image/svg+xml': 'svg',
};
const MAX = 10 * 1024 * 1024;
const json = (body: unknown, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });

/** Upload one image to R2. Returns { url } to use in pages, events and sponsors. */
export const POST: APIRoute = async ({ request }) => {
  let form: FormData;
  try { form = await request.formData(); } catch { return json({ error: 'Send the image as a form upload.' }, 400); }
  const file = form.get('file');
  if (!(file instanceof File) || !file.size) return json({ error: 'Choose an image to upload.' }, 400);
  const ext = TYPES[file.type];
  if (!ext) return json({ error: 'That file type isn’t supported. Use JPG, PNG, WebP, GIF or SVG.' }, 415);
  if (file.size > MAX) return json({ error: 'That image is over 10 MB. Choose a smaller one.' }, 413);

  const base = slugify(file.name.replace(/\.[^.]+$/, '')).slice(0, 60) || 'image';
  const key = `uploads/${new Date().getUTCFullYear()}/${Date.now()}-${base}.${ext}`;
  await env.MEDIA.put(key, file.stream(), {
    httpMetadata: { contentType: file.type, cacheControl: 'public, max-age=31536000, immutable' },
    customMetadata: { originalName: file.name.slice(0, 200) },
  });
  return json({ url: `/media/${key}`, name: file.name });
};
