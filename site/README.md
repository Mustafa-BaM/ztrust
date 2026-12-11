# Z Trust marketing site

Static, bilingual (English `/`, Arabic `/ar/`). One content file: `build.mjs`.

- Build: `node site/build.mjs` → `site/dist` (committed, so hosting needs no build step).
- Host: Cloudflare Pages project with root directory `site/dist`, no build command.
- Prices are read live from the public `plans` table in Supabase; change a price there and both the site and the app update.
- Settings (env when building): `APP_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` (publishable key).
- Screenshots in `site/assets` are real captures of the app with the sample data.
