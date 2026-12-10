# Warsaw Bands website

The website for the Warsaw Community High School bands: [warsawbands.org](https://warsawbands.org).

- **Public site** in the orange-and-black "Bold" design: home, lineup pages for each ensemble, events (Upcoming / All / Past and a calendar feed), event pages with photos and a map, volunteers and volunteer roles, sponsors, contact form, and policy pages. Every page works on phones; the header turns into a full-screen menu.
- **On-page editing:** there's no separate admin area. Sign in at `/admin/login` and every page shows an **Edit bar**:
  - click any outlined text to change it; click a block of text for the rich-text toolbar; hover a photo to replace it
  - “+ Add” cards create events, lineup pages, volunteer roles, sponsors, tiers, event photos, and lineup-page sections (text, photo gallery, video, button banner)
  - changes save as **drafts** that only signed-in editors see; **Publish** makes them live
  - the **Manage** panel holds Drafts and (admins only) Users and Settings
- **Roles:** *Editors* change content. *Admins* also invite and remove people, change roles, and edit site settings. Invites (and password resets) are emailed links that last 7 days.

## Stack

| Piece | What it does |
|---|---|
| [Astro](https://astro.build) 7 | Renders every page on the server |
| Cloudflare Workers | Hosting, via `@astrojs/cloudflare` |
| Cloudflare D1 (`DB`) | Pages, events, sponsors, settings, users |
| Cloudflare R2 (`MEDIA`) | Photos uploaded in the admin, served from `/media/...`, and the stored share images |
| Cloudflare Browser Rendering (`BROWSER`) | Draws the share (link-preview) image for each lineup page |
| Tiptap | The rich-text editor used when editing a page |
| Cloudflare Email Sending (`EMAIL`) | Contact-form messages and invite emails |

Content copied from the old site is loaded by `migrations/0002_content.sql`. Its images live in `public/seed/`.

## Local development

You need Node 22 or newer.

```sh
npm install
npm run db:migrate:local      # creates the local database with all the copied content
echo "ADMIN_SETUP_KEY=localdev" > .dev.vars
npm run dev                   # http://localhost:4321
```

Local D1 and R2 are simulated in `.wrangler/`, so nothing touches production. To create a local admin account, open `/admin/setup` and use the key `localdev`.

## Deploying (Cloudflare Workers Builds)

Connect this GitHub repo to a Worker in the Cloudflare dashboard (**Workers & Pages → Create → Import a repository**). Then use these build settings:

| Setting | Value |
|---|---|
| Build command | `npm run build` |
| Deploy command | `npm run deploy` |
| Non-production branch deploy command | `npx wrangler versions upload` |
| Root directory | `/` |

- **`npm run deploy`** runs `wrangler deploy`, then `wrangler d1 migrations apply DB --remote`. The first deploy creates the D1 database and the R2 bucket automatically. The migrations then load the schema and all the copied content. Later deploys only apply new migrations.
- **Preview builds:** non-production branches upload a preview version with its own URL. Previews use the **same** database and bucket as production, so edits made in a preview's admin are real.

### After the first deploy

1. **Set the setup key:** in the Worker's **Settings → Variables and Secrets**, add a secret `ADMIN_SETUP_KEY`, or run `npx wrangler secret put ADMIN_SETUP_KEY`.
2. **Create the first admin account:** visit `https://<your-worker>/admin/setup` and enter that key. Setup locks itself once an account exists. Invite everyone else from **Manage → Users** on any page.
3. **Point the domain at the Worker:** add `warsawbands.org` under the Worker's **Settings → Domains & Routes**. Only do this when you're ready to switch over from the old site.

### ParentSquare calendar sync

Every hour (cron trigger in `wrangler.jsonc`, handled in `src/worker.ts`) the site reads the band's ParentSquare calendar
link and adds new events as hidden, waiting for an editor to approve them on the Events page. Set the link and choose
which kinds of events to bring in under **Manage → Calendar** (admins). To test the hourly job locally:
`npx wrangler dev --test-scheduled`, then open `/cdn-cgi/handler/scheduled?cron=7+*+*+*+*`.

### Contact form and invite emails (Cloudflare Email Sending)

Contact-form messages are emailed (not stored on the site) to the address set privately in that lineup page's **Page settings** (General Inquiry uses the address in **Manage → Settings**). Email addresses are never shown on the public site.

The `EMAIL` binding and the `EMAIL_FROM` sender are already in `wrangler.jsonc`. To turn sending on:

1. Onboard the domain: `npx wrangler email sending enable warsawbands.org` (or in the dashboard under **Email Service**). The sender address must be on a domain that's onboarded.
2. Deploy. Until the domain is onboarded, the contact form shows visitors an error instead of sending (messages aren't stored on the site). Invite links can be copied from the Users tab.

Locally, `wrangler dev` simulates the binding and prints emails to the console instead of sending them.

## Project layout

```
migrations/          D1 schema (0001), copied content (0002), on-page editing (0003)
public/seed/         images copied from the old site
public/images/       logo and the instrument cutouts used in page headers
src/pages/           public routes; sign-in, setup and invites under src/pages/admin
src/pages/api/edit.ts   the one endpoint the on-page editor talks to
src/edit/            edit bar, editing script, Manage panel, Tiptap editor (loaded only for editors)
src/components/      the site header and phone menu
src/lib/             data access, drafts + publish, auth, email, HTML sanitizing, calendar feed
```

Old-site URLs keep working: `/about/...`, `/events/...`, `/volunteers/...`, `/pages/...`. Also `/calendar` now redirects to `/events`, and `/login` redirects to `/admin/login`.
