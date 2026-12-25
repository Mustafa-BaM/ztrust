# Z Trust marketing site

Static, in 11 languages (English at `/`, the others at `/<code>/`: ar, es, fr, zh, pt, ru, ur, tr, id, de). Texts live in `content/<code>.mjs`; `build.mjs` lays them out.

- Check: `node site/check.mjs` after a build (language tags, links between languages, app links, images, untranslated text).

- Build: `node site/build.mjs` → `site/dist` (committed, so hosting needs no build step).
- Host: Cloudflare Pages project with root directory `site/dist`, no build command.
- Prices are read live from the public `plans` table in Supabase; change a price there and both the site and the app update. The build stops if the table is older than migration 0039; `PLANS=fallback` builds from the list in `build.mjs`.
- Settings (env when building): `APP_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY` (publishable key).
- Screenshots in `site/assets` are real captures of the app with the sample data.
- Brochures in `site/files` (PDF) are copied to `dist/files`; `BROCHURE` in `build.mjs` sets which language links to one.
