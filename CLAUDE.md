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
  Event images are uploads (R2 `MEDIA`, `/media/uploads/…`), not repo files: Fish Fry (Jan 29, 2027) uses option C, the top-down platter (canvas page "Fish Fry image").
- **Featured event on the home page** (Bobbie chose option A "Ticket band", Dec 17, 2026; canvas page "Public site", row "featured event"):
  a cream block right under the hero (date tile, title, date · time · place, first sentence, prices, Buy tickets → `/events/<slug>#buy`
  when online sales are open, Details, "Online sales end …"). One event at a time, in the `featured` setting (`src/lib/featured.ts`),
  live at once: "Show on the home page" on the event page (published, upcoming events only) or Change featured event / Remove on the
  home page in edit mode (Remove and replacing another ask first). It leaves the home page by itself after the event or if hidden. With none chosen (or it is past/hidden) the next upcoming published event shows ("Next event"; editors see "Choose featured event", no Remove); with no upcoming event the section is not shown at all (Bobbie, Dec 17, 2026).
  **Event banner** (Bobbie chose option 1, the black strip, 56px; canvas page "Public site", row "Phone banner"): `.top-strip`
  (`src/components/TopStrip.astro`, in `Layout.astro`) at the very top of **every page**, phones and desktop (Bobbie: "across the
  entire site, not just the home page"); not on checkout or the order page (`<Layout banner={false}>`). "★ <title> · Fri Jan 29 ·
  Tickets →" (Buy box while online sales are open, else Details → event page). Turned on per event with **Banner at the top of the
  site** under Selling online in the Tickets section (`events.tix_banner`, migration `0013_event_banner.sql`, off by default). The
  featured event wins if its banner is on, else the soonest upcoming published one; gone after the event (`bannerForSite`).
  Bobbie had the "Payments go to the Band Boosters account…" note under Selling online removed. `tests/home-banner.test.mjs`.
  `tests/featured-event.test.mjs`.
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
- **No jumping (Bobbie, Dec 17, 2026):** edits must not reload the page or scroll to the top. The event page's Tickets
  section refreshes in place after a change (`refresh` in `tickets-admin.ts` fetches the page and swaps the section and
  the Buy box, keeping the open tab and search). Everything else uses `reloadInPlace()` (`src/edit/api.ts`), which reloads
  back at the same scroll spot (instant, not the site's smooth scroll). Never call a bare `location.reload()`.
- Live immediately (not drafted): hide/show, delete, reorder, event photos + captions, site settings. Bobbie hasn't asked to change this.
- **ParentSquare calendar sync** (`src/lib/calendar-sync.ts`, hourly cron in `src/worker.ts`): events from the band's
  ParentSquare .ics feed come in hidden (`sync_state = 'pending'`); editors Approve or Dismiss them on the Events page.
  Manage → Calendar (admins): the feed link (kept in the `calendar` setting, not in git) and checkboxes for which event
  kinds to bring in (concerts, contests, games, parades, fundraisers, parties on; rehearsals, camps, meetings, auditions,
  school days off). Kind and ensemble come from words in the title. Feed events matching an existing event (same day,
  similar title) are linked; the date/time come from ParentSquare. Later feed changes update fields not edited on the site
  (compared with `feed_*` columns). Deleting a synced event leaves a dismissed stub so it doesn't come back.
- Times copied from the old site were 5 hours early (time-zone bug); linked events get ParentSquare's time.
- **Manage panel:** Drafts, Students (event pages only), Users, Contacts, Calendar and Settings (Users and after: admins only). Tabs are disabled while a tab loads.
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

## Ticket sales (live on warsawbands.org since Dec 17, 2026; merged from branch `tickets`)

- Mockups: canvas page "Tickets" (Bobbie approved them; follow them exactly, the door scanner may differ).
- Turned on per event in the editors' **Tickets** section on the event page (`src/components/TicketsAdmin.astro`,
  `src/edit/tickets-admin.ts`); settings save live. Data: migrations `0006`–`0011`, logic in `src/lib/tickets.ts`.
- **Paper tickets:** editors make numbered blocks for students (Manage → Students holds the sellers and their 6-digit codes. Bobbie (Dec 17, 2026): one way to add students,
  the list at the top ("One student name per line"; Enter is a new line, never a submit; no single add, no Import list button),
  with "Assign tickets to each student": a +/− box for each of the event's ticket types (all start at 0; the button is disabled while Assign is ticked and all are 0; nothing
  hard-coded), which makes a block of that mix for each new student for the event page's event (`tix-student-import` with
  `blocks: { event, types: [{ id, n }] }`, checked before anyone is added). A spreadsheet paste joins its columns with spaces ("A⇥Adams" → "A Adams"; keeping only the first column once made 224 one-letter students); the hint under the box says so. A name already on the students list or listed twice (case and extra spaces ignored; hidden students don't count) adds nobody, and the message names them and suggests a middle initial; renaming is checked the same way (`checkStudentNames`, Bobbie Dec 17, 2026). The Students tab is only in
  Manage on an event page (the Assign line only when that event sells tickets);
  Bobbie had the code cards page removed Dec 17, 2026; envelope stickers carry the codes). Blocks always take the next free
  numbers (no "Numbers start at" field, Bobbie Dec 17, 2026). Print sheets `/events/<slug>/tickets/print?block=`, laid out for Avery 5371 perforated business cards (10 per Letter sheet, 3.5″ × 2″, nothing drawn on the perforations), each ticket
  with its own 8-character code + QR and the time it was issued. The sheet's 0.75″ side margins are perforated per card, so each ticket
  tears off with a stub: it shows the type and number sideways ("ADULT No. 0172"; "TICKET" for one-type events), centered in the margin,
  and the left column prints upside down so its stubs land in the left margin (mockup row "Proposal — ticket stub in the margin", Bobbie approved Dec 15, 2026).
  The print page's bar offers **All blocks together** (default; tickets run on, 10 a sheet, to save paper;
  each ticket still says who sells it) or **One block per page**; shown when printing more than one block, remembered in the `wb_print_layout` cookie (`?layout=`).
  "Take back unsold tickets" leaves tickets already scanned at the door (they were used). When every ticket in a block is sold or void,
  its ⋯ menu greys out "Reassign to another student" and "Take back unsold tickets" and the server refuses both (Bobbie, Dec 17, 2026). Removing a student credited on
  anything (tickets, blocks or an online order, even unpaid) hides them (`active = 0`) instead of deleting.
  A block counts as printed when the print dialog opens (`beforeprint` → `tix-mark-printed`), not when its print page is opened (Bobbie, Dec 17, 2026).
  Printing never reprints sold, checked-in or void tickets (Bobbie, Dec 17, 2026); a block's Print button is disabled when
  the block is void or every ticket is sold.
  Editors record who bought paper tickets in a block's Sales dialog.
  The Ticket blocks list has **one line per student** (Bobbie, Dec 17, 2026): name and seller code once ("2 blocks · 3 of 10 sold"), each of their
  blocks underneath with its own numbers and one **Actions** menu (Print tickets, Sales, Reassign, Take back unsold tickets, Void; Bobbie, Dec 17, 2026) (`<tbody data-student-group>`; search shows or hides the whole student).
  Under a student's blocks an **Online** line lists the online orders credited to them ("2 orders · 3 tickets · $25", buyers underneath; void tickets left out);
  a student who only sold online gets a group too. Actions › Sales opens the **student's Sales** ("<name>’s sales", mockup "J Stump’s sales"):
  every block they have for the event (editable, starts at the block clicked) and their online orders (read only); saved in one batch
  (`tix-student-sales` / `tix-sales-save`, `studentSales` / `saveSales`).
  **Nothing destructive without a confirm** (Bobbie, Dec 17, 2026): Reassign, Take back, Void, delete/remove anything, cancel an invite,
  change/remove an order's credit, and saving Sales that unsells a ticket all ask first (`tests/student-online-actions.test.mjs` checks). Its "Paid on GiveButter" note is centered in the same column as the Actions buttons.
  An online order can be credited to a student after the sale, or changed or un-credited ("Credit a student" / "Change" under Credit to;
  `tix-order-credit` → `creditOrder`, order + its tickets in one batch, only active students; Bobbie, Dec 17, 2026). On phones (≤720px) each student is a card (`.tx-ph-head` header), nothing scrolls sideways.
  The door list's Sold by is first initial + last name ("J. Stump", `stickerName`); online orders have an ONLINE badge by the ticket # (`tests/student-online-actions.test.mjs`).
  Bobbie had the student sign-in page (`/sell`) removed (Dec 12, 2026): students don't sign in; their code is only for crediting sales.
- **Online:** Buy box → our checkout (`/events/<slug>/checkout`) saves a pending order → pay on **GiveButter** as a one-time
  donation (Bobbie's choice): the campaign’s donation link (one campaign can serve every event) gets `?amount=` and the order token as `utm_content` (`payUrl`).
  GiveButter's webhook (`/api/givebutter`, secret `GIVEBUTTER_WEBHOOK_SECRET`) finds the event by the campaign's short code (`campaign_code`, e.g. `UH6JD1`; it matches an event whose `gb_code`, the last part of the campaign link, is the code or ends in `-<code>`, any case), then the order by that token (email as a fallback;
  a smaller gift gets as many tickets as it covers), issues tickets and emails the link to `/tickets/<token>`. Each delivery logs what it did (`wrangler tail` shows e.g. "givebutter webhook: not a ticket campaign"). GiveButter's thank-you / redirect URL is `<site>/tickets/latest` (goes to the buyer's order via the `wb_order` cookie). Refunds are done in GiveButter; its refund webhook voids the tickets (a partial refund voids only what it no longer
  covers, unused tickets first; each refund counts once, migration `0007_ticket_refunds.sql`).
  **Off to GiveButter** (Bobbie, Dec 17, 2026; canvas page "Tickets", row "Proposal — Off to GiveButter"): after checkout
  (`/tickets/<token>?go=1`) the page says why GiveButter (all our online payments; the receipt shows a gift to the Band Boosters;
  Bobbie left out a note about GiveButter's optional tip) and counts down 8 s before going to GiveButter, with Pause / Resume;
  Pay works at once. Coming back later shows the notes without the countdown. `tests/gb-handoff.test.mjs`.
  A student's share link `/events/<slug>?seller=<code>` credits the sale to them.
  **Additional donation** (Bobbie, Dec 17, 2026): a "$" box in the buy box under the seller code (separator line); the total and the
  Check out button include it ("Check out · $34.00", note "Tickets $24 + donation $10"); checkout lists "Additional donation"; the order's
  `amount` is tickets + donation (no column: `donationOf()`), editors see "incl. $10 donation". Up to $5,000 (`parseDonation`); a bad one is
  left off and said so. Paying MORE than the order is never refunded (it's a gift to the band).
  **Short payments** (Bobbie, Dec 17, 2026): paying less than the tickets gives the tickets the money covers (dearest first) and
  keeps the rest in `ticket_orders.short` (JSON items, migration `0012_order_short.sql`); the order page and email say "You paid $15,
  which covers 3 of your 4 tickets" with a "Pay the $5 left" GiveButter link (same token); that payment (`topUpOrder`, one batch, once per
  GiveButter id via `ticket_gb_ids`) adds the missing tickets to the same order. Editors see "Paid $15 of $20 · 1 ticket short".
  **One waiting order per buyer** (Bobbie, Dec 17, 2026): checking out again with the same email for the same event (any device) updates
  the unpaid order (tickets, amount, name, phone; seller kept if none given) and keeps its token, so a payment for the older version
  still finds it and gets what the money covers. Editors can **Delete** a waiting order (`tix-order-delete`, only pending with no tickets;
  the confirm says a later payment wouldn't issue tickets automatically).
  **Waiting for payment** (Bobbie, Dec 17, 2026): pending online orders are listed for editors at the top of the Online orders tab
  (buyer, email/phone, what they ordered, seller, when they started, amount, "Check GiveButter"), the tab says "· N waiting" and the
  overview has a one-line note, so editors can contact a buyer whose payment never came through (`listPendingOrders`).
  **Mark paid** (Bobbie, Dec 17, 2026): when GiveButter took a payment the site never heard about, an editor clicks Mark paid on the
  waiting order and types the GiveButter transaction ID and the amount (`tix-order-paid` → `markOrderPaid`). Same as the webhook
  (`fitPayment` is shared: short payments keep owed tickets), tickets emailed; the ID is kept (`gb_tid` + `ticket_gb_ids`), so a late
  webhook for it or a sub-transaction says "already done" (`gbIdUsed`) and refunds still find the order. `tests/mark-order-paid.test.mjs`.
- **Envelope stickers** (mockups: canvas page "Tickets", rows "Proposal — envelope stickers"; Bobbie approved): "Print envelope
  stickers" next to "Make ticket blocks" opens `/events/<slug>/tickets/stickers`: one 2″ × 4″ label per student with blocks for
  that event (10 a Letter sheet, Avery 5163/8163 layout), printed once per event: the event and date, "Buy tickets from", the
  name as first initial + last name, the seller code, a QR to `/s/<code>` and the printed link. No block info (the QR isn't
  per block). `/s/<code>` (`src/pages/s/[code].astro`, helpers in `src/lib/seller-link.ts`) saves the code in the `wb_seller`
  cookie for 14 days, then goes to the one event on sale online, a "Pick an event" list if several, or /events if none;
  `/s/remove` forgets it. The buy box fills in the saved code with a Change button and a green check line "This sale counts for <name>."; checkout shows the same line under the order box (Bobbie, Dec 17, 2026). Typing the 6th digit of a code looks it up (`/api/tickets` action `seller`, through `guardedStudentByCode`, so wrong codes count as guesses) and shows the name or "No student has that code." Covered end to end by `tests/seller-credit.test.mjs`.
- **Ticket types** (Adult, Child, … up to 6; migration `0009_ticket_types.sql`, table `ticket_types`): edited in the event's
  Tickets section (left half of the settings box; right half is selling online). Mockups: canvas page "Tickets", row
  "Proposal — ticket types" (Bobbie approved). **Blocks are made by type** (mockup row "Proposal — ticket blocks made by type", Bobbie approved Dec 13, 2026):
  Make ticket blocks sets how many of each type every picked student gets (the same mix for all of them; another round
  for a different mix, e.g. "4 Child for these two"). Each block is one run of numbers grouped by type in the types' order;
  each ticket gets its `type_id` and `price` when made, and the type is printed on it ("ADULT $12"). The Sales dialog
  shows the type instead of asking. Migration `0011_block_ticket_types.sql` made older untyped block tickets Adult.
  (Untyped tickets would still get tick boxes and the scanner's "which kind" question, but none are left.) Each ticket keeps the price it sold for (`tickets.price`); orders keep
  `items` JSON. A type with sales (a sold ticket, even voided later, or a paid/refunded online order) can't be removed: its × is
  disabled and `saveTypes` refuses (Bobbie, Dec 17, 2026); one on unsold tickets or unpaid orders only is hidden, an unused one deleted. Each type has **Where it's sold**: Online + paper or Paper only (`ticket_types.online`, migration `0010_paper_only_types.sql`; mockup row "Proposal — paper-only ticket types", Bobbie approved) — e.g. Adult online, Child on paper. Paper-only types stay on printed tickets but are left out of the buy box, checkout and direct GiveButter buys; the buy box names them underneath ("… tickets are sold by band students and at the door"). Free types are always paper only (GiveButter needs an amount); `soldOnline()` in tickets.ts decides. An underpaid order gets the tickets the money
  covers, dearest first; a partial refund keeps checked-in tickets first. `events.tix_price`/`tix_name` are unused leftovers.
- **Security:** seller codes (6 digits) are guarded by an exact D1 count of wrong tries (`guard_fails`, migration 0008:
  15 per visitor, 150 site-wide per 15 min) via `guardedStudentByCode`.
  Webhook tickets are capped by the money paid. `fulfillOrder` marks the order paid and inserts its tickets in ONE
  D1 batch (a transaction), numbering each ticket inside the insert (MAX(no)+1), so webhooks arriving together never
  share numbers, a repeated delivery adds nothing, and a failure leaves the order pending for GiveButter's retry.
  `makeBlocks` is one batch too and re-plans if an online sale took the numbers.
  **D1 allows only 100 bound values per query**: never build `IN (?,?,…)` from a list that can grow (blocks, students, tickets); use groups of 90,
  a range, or one query per event. Printing all 112 blocks gave a 500 because of this (fixed Dec 17, 2026; `tests/print-many-blocks.test.mjs`). Direct GiveButter buys are saved with
  their `gb_tid` so duplicates can't make a second order. Covered by `tests/tickets-concurrency.test.mjs`.
  **Load test** `tests/load-orders.test.mjs` (Bobbie, Dec 17, 2026): 50 checkouts at 5/s, then GiveButter webhooks at 5/s (repeats, short payments + top-ups,
  overpayments, seller codes) while editors make paper blocks and record paper sales; checks every order, ticket number 1…N, codes, blocks untouched.
  Scale up with `LOAD_RATE=20 LOAD_ORDERS=500 npm test -- tests/load-orders.test.mjs` (passed Dec 17, 2026).
- **Door:** `/events/<slug>/scan` (editors) reads QR codes with the camera (jsQR). The ticket list is saved on the phone, so it keeps
  working offline; check-ins queue and sync later. The bar shows when the list was last updated. Printable door list too (Bobbie had the spreadsheet download removed): **one table of every ticket, by ticket number** (Bobbie, Dec 17, 2026;
  mockup "Door list · Sold by “J. Stump”"): Ticket # first with a right-aligned ONLINE badge on online orders, then In, Buyer, Phone / email,
  Qty, Kind, Sold by ("J. Stump"; empty for an online order with no student). One row per run of consecutive numbers of the same record
  (online order, paper buyer, or a block's tickets with no buyer yet: Buyer empty). No block letters, no separate sections.
- **Proposal Worker removed** (Dec 17, 2026): the `warsawbands-tickets` Worker, its D1 copy and the wrangler env `tickets` / `npm run deploy:tickets` are gone. It shared the real R2 bucket `warsawbands-media`, which stays.

## Working with Bobbie

- **Standing rule (Bobbie, Dec 12, 2026): every new feature gets tests**, saved in `tests/` (`*.test.mjs`, Node's
  built-in test runner). **Bobbie (Dec 15, 2026): tests are never one-off.** Every test written (features, fixes, security
  checks) is saved in `tests/` and committed, so it keeps guarding the site; no throwaway test scripts for things worth checking again.
  **Bobbie (Dec 17, 2026): every new feature AND every change to a feature creates or updates its tests** in the same commit.
  **Anything that manages data (create, read, update, delete: events, students, drafts, tickets, users, …) is checked in
  the database**, not just by the response or the page: query the rows. Create: every item went in once, with the right
  values. Read: what's shown matches the rows. Update: the right rows changed, to the right values, and nothing else did.
  Delete: the rows (and what hangs off them) are gone, or kept/hidden where the site is meant to keep them. A refused
  request changes nothing. E.g. adding X students with Y tickets each: all X students exist, each has exactly Y tickets
  (right types and prices), and no ticket number or code overlaps or repeats, within the batch or with tickets already there.
  A **pre-push hook** (`.githooks/pre-push`, turned on by `git config core.hooksPath .githooks`, which `npm install` sets via
  `prepare`) runs `npm test` before every push to any branch, VS Code's Push/Sync included, and stops the push if a test fails
  (output in `.git/last-test-run.log`). Never push with `--no-verify`. Tests run against their own **test server and test database** (Bobbie, Dec 17, 2026):
  `npm test` (`tests/run.mjs`) starts `astro dev` on port 4329 with `WB_TEST_STATE` set, so it uses local D1/R2 in
  `.wrangler/test-state` (migrations applied on start) and its own Vite cache, apart from your own dev server and its data.
  `sql()` reads/writes that database file directly (`node:sqlite`), not through wrangler. One file: `npm test -- tests/x.test.mjs`.
  Tests make and remove their own data via `tests/helpers/local.mjs`
  (`makeFixture`/`cleanup`: a tagged test event, students and admin sign-in), so they never touch real data.
  **Run the test suite in a background agent** (Bobbie, Dec 17, 2026) so the conversation isn't tied up waiting. While working, run only the
  affected files; the push (its pre-push hook) is the one full run: don't run the whole suite separately before pushing (Bobbie: "double running tests").
  Browser tests use Playwright (dev dependency) via `launchBrowser()` in the helpers (e.g. `tests/edit-no-jump.test.mjs`).
- Work on `main` (Bobbie doesn't want a separate branch). Bobbie commits/pushes from VS Code.
- Keep the mockups and the built site in sync when the design changes.
