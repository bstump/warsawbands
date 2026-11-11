# Warsaw Bands website

The website for the Warsaw Community High School bands: [warsawbands.org](https://warsawbands.org).

- **Public site:** home page with the drill-chart hero, About pages for each ensemble, events (with Upcoming and Past tabs and a calendar feed), volunteers, sponsors, contact form, and policy pages.
- **Admin** at `/admin`: edit any page with a rich-text editor and photos, manage events (add, duplicate, photo galleries), sponsors, site settings, contact messages, and admin users.

## Stack

| Piece | What it does |
|---|---|
| [Astro](https://astro.build) 7 | Renders every page on the server |
| Cloudflare Workers | Hosting, via `@astrojs/cloudflare` |
| Cloudflare D1 (`DB`) | Pages, events, sponsors, settings, messages, users |
| Cloudflare R2 (`MEDIA`) | Photos uploaded in the admin, served from `/media/...` |
| Tiptap | The rich-text editor in the admin |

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
2. **Create the first admin account:** visit `https://<your-worker>/admin/setup` and enter that key. Setup locks itself once an account exists. Add more editors under **Admin → Users**.
3. **Point the domain at the Worker:** add `warsawbands.org` under the Worker's **Settings → Domains & Routes**. Only do this when you're ready to switch over from the old site.

### Contact form email (optional)

Every message is saved under **Admin → Messages**. To also email each group's address (set on each About page), turn on Cloudflare Email Sending:

1. Run `npx wrangler email sending enable warsawbands.org`, or onboard the domain in the dashboard.
2. Add the binding and sender to `wrangler.jsonc`:
   ```jsonc
   "send_email": [{ "name": "EMAIL" }],
   "vars": { "EMAIL_FROM": "website@warsawbands.org" }
   ```
3. Deploy. Each message is sent to that group's contact email, with the visitor as the reply-to address.

## Project layout

```
migrations/          D1 schema (0001) and copied content (0002)
public/seed/         images copied from the old site
src/pages/           public routes; admin under src/pages/admin
src/admin/           admin layout, styles, and the Tiptap editor
src/components/      shared UI (event tickets, sponsor tiers, page header)
src/lib/             data access, auth, HTML sanitizing, calendar feed
src/scripts/drill.ts the 86-marcher drill animation on the home page
```

Old-site URLs keep working: `/about/...`, `/events/...`, `/volunteers/...`, `/pages/...`. Also `/calendar` now redirects to `/events`, and `/login` redirects to `/admin/login`.
