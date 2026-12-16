# Warsaw Bands website — notes for Claude

Website for Warsaw Community High School Bands (warsawbands.org), Warsaw, Indiana.
Owner: Bobbie. Astro 7 + Cloudflare Workers, D1 database (`DB`), R2 for uploads (`MEDIA`).
See `AGENTS.md` for Astro dev-server conventions and `README.md` for setup and deploy.

## Design (the "Bold" direction)

- Mockups (all pages, desktop + phone, plus the editing screens) live on a Claude design canvas:
  https://claude.ai/artifact/WjBfKEBGwCuQDPkPVJBxkX — pages "Public site", "Editing & admin", "Shared parts".
- Inspired by the BOBS site: full-bleed orange and black blocks running edge to edge (Bobbie had the cream frame around the site removed), giant condensed headlines,
  pill buttons with an offset black shadow, instrument photo cutouts overlapping headlines.
- Colors: orange `#e2571a`, dark orange `#b8460f`, cream `#fbefc4`, black `#111`. Fonts: Anton (display), Archivo (text).
- Keep the orange/black scheme and the Warsaw Bands tiger logo (`public/logo.png` white, `public/images/logo-black.webp` black).
- Cutouts in `public/images/` were cut from the band's own photos (trumpet from the Holiday Concert image, drums from the drumline photo).
  Bobbie asked that cutouts not cover the headline text — keep them small and off to the sides, especially on phones.
- Every page must work on phones. On desktop (1100px and up) the header shows nav links; below that it shows only
  the MENU button, which opens a full-screen menu (never both). Menu order: Events, Ensembles, Sponsors, Volunteers,
  Raffle House Rules (`/pages/raffle-house-rules`), Contact.
- **Share (OG) images for lineup pages** (`src/lib/og.ts`, `/og/about/<slug>.png`): one 1200×630 template filled from the
  published title, summary and header photo, so new pages get one automatically; tenor drum cutout when there's no photo.
  Drawn by Cloudflare Browser Rendering (`BROWSER` binding), stored in R2 as `og/about/<slug>-<hash>.png`; the hash
  changes when the content does. Bump `TEMPLATE` in og.ts after changing the look. Mockups: canvas page "Share images".
- **Illustrated header images** (flat style, orange/black/cream; set in `pages.hero_image`). Bobbie wanted crowded scenes
  (many players, woodwinds too). Faces: the band is mostly white and Latino, so mostly light and tan skin tones with a couple
  of dark browns (Bobbie said earlier drafts had too many dark tones). In use: Pep Band `pep-band-section.webp` (option E),
  Band Boosters `band-boosters-trailer.webp` (J), Concert Band `concert-band-winds.webp` (K3), Jazz Band `jazz-band-stage.webp` (Z1),
  Marching Band `marching-band-block.webp` (M2), Winter Percussion `winter-percussion-show.webp` (P2), all in `public/images/`.
  Options are on canvas pages "Pep Band image", "Band Boosters image" and "Ensemble images". Winter Guard still uses a photo.
- All styles are in `src/styles/global.css` (public) and `src/edit/edit.css` (editor UI only).

## How editing works (no separate admin area)

- Sign in at `/admin/login`. Signed-in users browse the normal pages with an **Edit bar** (`src/edit/EditBar.astro`).
- Markup hooks rendered by pages only for editors: `data-e` (inline text), `data-e-rich` (Tiptap rich text),
  `data-e-img` (photo replace/remove), `data-e-input` (page settings inputs), `data-section` + `data-sf*` (lineup page sections),
  `data-act` (add / hide / show / delete / move / dialogs). Client code: `src/edit/edit.ts`, `manage.ts`, `rte.ts`.
- One API endpoint: `POST /api/edit` with `{ action, ... }` (`src/pages/api/edit.ts`).
- **Drafts:** text/photo/field edits save to the `drafts` table (`src/lib/drafts.ts`). Editors see pages with drafts applied
  (`loadDrafts(editing)` → `drafts.apply/all/setting`). **Publish** copies drafts into the real tables.
  New items are created hidden (`published = 0`) with a `_publish` draft.
- Live immediately (not drafted): hide/show, delete, reorder, event photos + captions, site settings. Bobbie hasn't asked to change this.
- **ParentSquare calendar sync** (`src/lib/calendar-sync.ts`, hourly cron in `src/worker.ts`): events from the band's
  ParentSquare .ics feed come in hidden (`sync_state = 'pending'`); editors Approve or Dismiss them on the Events page.
  Manage → Calendar (admins): the feed link (kept in the `calendar` setting, not in git) and checkboxes for which event
  kinds to bring in (concerts, contests, games, parades, fundraisers, parties on; rehearsals, camps, meetings, auditions,
  school days off). Kind and ensemble come from words in the title. Feed events matching an existing event (same day,
  similar title) are linked; the date/time come from ParentSquare. Later feed changes update fields not edited on the site
  (compared with `feed_*` columns). Deleting a synced event leaves a dismissed stub so it doesn't come back.
- Times copied from the old site were 5 hours early (time-zone bug); linked events get ParentSquare's time.
- **Manage panel:** Drafts, Users, Contacts, Calendar and Settings (all but Drafts admins only). Tabs are disabled while a tab loads.
  Drafts leaves out ParentSquare events not approved yet (pending/dismissed); Calendar lists upcoming dismissed events with "Bring back". Bobbie had the Messages inbox removed: emails go straight to the band.
- **Roles:** `admin` (manage users + settings) and `editor` (content only). Invites are emailed links (`/admin/invite?token=…`, 7 days);
  inviting an existing user works as a password reset. First account via `/admin/setup` + `ADMIN_SETUP_KEY`.

## Security (pen test, Dec 11, 2026)

- Every URL an editor types is checked on save (`cleanValue` in `drafts.ts`, using `src/lib/safe-url.ts`) and again when
  rendered; Publish re-cleans each draft. Section data keeps only known keys and its body goes through `sanitizeHtml`.
- `sanitize.ts` drops raw-text tags (xmp, plaintext, noembed, …) with their content and decodes entities before checking links.
- Rate limits: Workers rate-limit bindings `RL_GUESS` / `RL_FORM` (`src/lib/ratelimit.ts`) on login and the contact form.
  They're approximate (bursts get through), so don't rely on them for short codes.
- Contact form uses Cloudflare Turnstile, invisible mode (`src/lib/turnstile.ts`): site key is a var in `wrangler.jsonc`, secret is the
  Worker secret `TURNSTILE_SECRET_KEY` (skipped if unset). `.dev.vars` has the always-pass test keys. Invisible mode requires the
  privacy policy's "Spam Protection" paragraph linking Cloudflare's Turnstile Privacy Addendum (keep it).
- Security headers are set in `src/middleware.ts` (no framing, nosniff, Referrer-Policy, HSTS) with a full
  **Content-Security-Policy**: scripts only from our own files + Cloudflare Turnstile + Cloudflare Web Analytics (its beacon is added by Cloudflare
  at the edge, so it's not in our code or local builds) (no inline `<script>` and no `onclick=`;
  `vite.build.assetsInlineLimit: 0` in `astro.config.mjs` keeps Astro from inlining small scripts), Google Fonts, frames
  for Google Maps / YouTube (nocookie) / Turnstile. Styles keep `'unsafe-inline'` (inline `style=""` is used throughout).
  A new outside service (script, frame, font) must be added to the CSP list. In dev, scripts also allow `'unsafe-inline'` (Vite).
- `/.well-known/security.txt` (`src/pages/.well-known/security.txt.ts`) points to `/contact?to=website` (no email), Expires a year out.
- Cloudflare (dashboard, warsawbands.org): Always Use HTTPS on; one rate-limiting rule "Sign-in Rate Limit"
  (/admin/login, /admin/setup, /admin/invite: 5 requests / 10 s per IP → block 10 s; the Free plan allows only one).
  Bot Fight Mode stays off (it could block webhooks, e.g. GiveButter's for ticket sales). `server: cloudflare` is Cloudflare's own header (can't be removed).

## Content decisions Bobbie made

- **No email addresses on the public site** (spam). That includes the contact page and the Volunteers page.
- **Contact form departments** (`src/lib/contacts.ts`, `contacts` setting): Manage → Contacts (admins) lists each
  "Contact" (name in the Department dropdown) and "Email" (comma-separated for several recipients), add/remove/reorder.
  Default list Bobbie chose: General Inquiry, Band Boosters, Performances/Events, Corporate Partnership, Fundraising, Website, Raffle.
  A contact with no address sends to the first one that has one. `/contact?to=<id>` preselects (id stays when renamed).
  Lineup pages no longer have their own contact (`pages.contact_email` and `site.general_email` are unused leftovers, only read
  once to seed the list). No "your message goes straight to…" confirmation, no helper text under the dropdown.
- Lineup page "Send a message" buttons open `/contact`; "Become a sponsor" opens `/contact?to=corporate-partnership`.
- Lineup pages can be expanded with sections (`page_sections`: text, gallery, video, button; presets like Directors & staff).
- Contact-form emails use a styled template (`src/lib/emails.ts`, shared with the invite/reset email; mockups on canvas page "Emails"): sender
  "<visitor> via Warsaw Bands", subject "<group>: <subject>", orange header with the group name, Reply goes to the visitor (no reply button: Bobbie removed it, mailto can only open a new email).
- Email sending uses **Cloudflare Email Sending**: `send_email` binding `EMAIL` + `EMAIL_FROM` in `wrangler.jsonc` (`src/lib/mail.ts`).
  Messages are NOT stored (table dropped in migration 0004); if sending fails, the form shows the visitor an error with the phone number.
- Sponsor tiers (from the data): Partners, Roaring Tiger, Champion, Fan.
- Content was copied from the old site into `migrations/0002_content.sql`; `0003_on_page_editing.sql` adds roles, invites, drafts, sections; `0004_drop_messages.sql` drops the old messages table; `0005_calendar_sync.sql` adds the ParentSquare sync columns.

## Status (as of Dec 8, 2026)

- Done and pushed to GitHub `main` (commit 152601d): redesign of every page, on-page editing, roles/invites, migration 0003.
  Tested locally with `wrangler dev` (desktop + phone screenshots, editing flow in a real browser).
- Not done yet:
  1. Onboard `warsawbands.org` in Cloudflare Email Service so contact/invite emails send. If deploy fails because email
     isn't set up, temporarily remove the `send_email` line from `wrangler.jsonc`.
  2. Pushing to `main` deploys warsawbands.org automatically (Cloudflare builds from GitHub); `npm run deploy` is only for a manual deploy.
- Possible follow-ups: make hide/delete/reorder wait for Publish; a real map embed key if Google's keyless embed is ever blocked.

## Working with Bobbie

- **Tests (Bobbie, Dec 12 and Dec 15, 2026): every new feature gets tests, and tests are never one-off.** Each test written
  (features, fixes, security checks) is saved in `tests/` (`*.test.mjs`, Node's built-in test runner) and committed, so it keeps
  guarding the site. Tests run against the local dev server and local D1 (`tests/helpers/local.mjs` starts `astro dev --background`
  if needed, and makes/removes its own tagged data). A **pre-push hook** (`.githooks/pre-push`, turned on by
  `git config core.hooksPath .githooks`, which `npm install` sets via `prepare`) runs `npm test` before every push, VS Code's
  Push/Sync included, and stops the push if a test fails (output in `.git/last-test-run.log`). Never push with `--no-verify`.
- Work on `main` (Bobbie doesn't want a separate branch). Bobbie commits/pushes from VS Code.
- Keep the mockups and the built site in sync when the design changes.
