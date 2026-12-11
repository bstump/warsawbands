/**
 * Link-preview (Open Graph) images for lineup pages, 1200 × 630.
 *
 * One template, filled in from the page's published title, summary and header photo, so new pages
 * get an image with no extra work. Images are drawn by Cloudflare Browser Rendering (the `BROWSER`
 * binding) and stored in R2 under og/about/<slug>-<version>.png. The version is a hash of what the
 * image shows, so publishing a new title, summary or photo makes a new image (and a new URL, which
 * makes Facebook, iMessage and others fetch it again).
 */
import { env } from 'cloudflare:workers';
import puppeteer from '@cloudflare/puppeteer';
import type { Page } from './db';

/** Bump when the template's look changes, so every image is redrawn. */
const TEMPLATE = 2;
const W = 1200;
const H = 630;

export async function ogVersion(page: Pick<Page, 'title' | 'summary' | 'hero_image'>) {
  const data = new TextEncoder().encode(JSON.stringify([TEMPLATE, page.title, page.summary, page.hero_image]));
  const hash = new Uint8Array(await crypto.subtle.digest('SHA-256', data));
  return [...hash.slice(0, 5)].map((b) => b.toString(16).padStart(2, '0')).join('');
}

/** The URL to put in og:image for a lineup page. */
export async function ogImagePath(page: Pick<Page, 'slug' | 'title' | 'summary' | 'hero_image'>) {
  return `/og/about/${page.slug}.png?v=${await ogVersion(page)}`;
}

const esc = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);

/** Reads a site image (static asset, R2 upload or full URL) as a data: URL, so the browser needs no access to the site. */
async function dataUrl(src: string, origin: string): Promise<string | null> {
  try {
    let res: Response | null = null;
    if (src.startsWith('/media/')) {
      const obj = await env.MEDIA.get(decodeURIComponent(src.slice('/media/'.length)));
      if (obj) res = new Response(obj.body, { headers: { 'content-type': obj.httpMetadata?.contentType ?? 'image/webp' } });
    } else if (src.startsWith('/')) {
      res = await env.ASSETS.fetch(new URL(src, origin));
    } else if (/^https?:\/\//.test(src)) {
      res = await fetch(src);
    }
    if (!res || !res.ok) return null;
    // Only real picture types go into the page (the type is written into the HTML), and nothing over 8 MB.
    const t = (res.headers.get('content-type')?.split(';')[0] ?? '').trim().toLowerCase();
    const type = /^image\/(png|jpeg|webp|gif|avif)$/.test(t) ? t : 'image/webp';
    if (Number(res.headers.get('content-length') || 0) > 8e6) return null;
    const bytes = new Uint8Array(await res.arrayBuffer());
    if (bytes.length > 8e6) return null;
    let bin = '';
    for (let i = 0; i < bytes.length; i += 0x8000) bin += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
    return `data:${type};base64,${btoa(bin)}`;
  } catch (err) {
    console.error('OG image: could not read', src, err);
    return null;
  }
}

/** The card's HTML. Matches the "Share images" mockups on the design canvas. */
export async function ogCardHtml(page: Pick<Page, 'title' | 'summary' | 'hero_image'>, origin: string) {
  const [logo, photo, drum] = await Promise.all([
    dataUrl('/images/logo-black.webp', origin),
    page.hero_image ? dataUrl(page.hero_image, origin) : Promise.resolve(null),
    dataUrl('/images/tenor-drum.webp', origin),
  ]);
  const n = page.title.length;
  // The title steps down as it gets longer, so it always fits the left column.
  const size = n <= 14 ? 132 : n <= 20 ? 112 : n <= 30 ? 96 : 80;
  const right = photo
    ? `<img class="photo" src="${photo}" alt="">`
    : drum ? `<img class="drum" src="${drum}" alt="">` : '';
  return `<!doctype html><html lang="en"><head><meta charset="utf-8">
<link href="https://fonts.googleapis.com/css2?family=Anton&family=Archivo:wght@800&display=swap" rel="stylesheet">
<style>
html,body{margin:0;width:${W}px;height:${H}px;overflow:hidden}
.card{position:relative;width:${W}px;height:${H}px;background:#e2571a;color:#111;font-family:'Archivo',system-ui,sans-serif}
.left{position:absolute;left:0;top:0;bottom:0;width:640px;box-sizing:border-box;padding:56px 0 52px 64px;display:flex;flex-direction:column;justify-content:space-between}
.logo{width:209px;height:90px;display:block}
.text{display:flex;flex-direction:column;gap:14px}
.kicker{margin:0;font-weight:800;font-size:22px;line-height:1.2;text-transform:uppercase;letter-spacing:.1em}
h1{margin:0;font-family:'Anton',Impact,sans-serif;font-weight:400;font-size:${size}px;line-height:.88;color:#fbefc4;text-transform:uppercase;overflow-wrap:anywhere}
.url{margin:0;font-weight:800;font-size:20px;letter-spacing:.08em;text-transform:uppercase}
.photo{position:absolute;right:52px;top:48px;width:468px;height:520px;object-fit:cover;box-sizing:border-box;border:5px solid #111;border-radius:32px;box-shadow:12px 14px 0 #111}
.drum{position:absolute;right:40px;top:70px;width:470px;height:472px;transform:rotate(-8deg);filter:drop-shadow(14px 20px 18px rgba(60,20,0,.35))}
</style></head><body><div class="card">
<div class="left">
${logo ? `<img class="logo" src="${logo}" alt="">` : '<span></span>'}
<div class="text">${page.summary ? `<p class="kicker">${esc(page.summary)}</p>` : ''}<h1>${esc(page.title)}</h1></div>
<p class="url">warsawbands.org</p>
</div>
${right}
</div></body></html>`;
}

/** Draws the card in a headless browser and returns the PNG bytes. */
export async function renderOgPng(html: string): Promise<Uint8Array> {
  const browser = await puppeteer.launch(env.BROWSER);
  try {
    const tab = await browser.newPage();
    await tab.setViewport({ width: W, height: H, deviceScaleFactor: 1 });
    await tab.setContent(html, { waitUntil: 'networkidle0', timeout: 15000 });
    await tab.evaluate(() => document.fonts.ready.then(() => true));
    return (await tab.screenshot({ type: 'png' })) as Uint8Array;
  } finally {
    await browser.close();
  }
}
