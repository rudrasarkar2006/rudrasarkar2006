# Rudra Sarkar Surja — Personal Portfolio

Multi-page personal portfolio built with semantic HTML, modular CSS (`styles.css`), vanilla JavaScript (`js/`), Lenis smooth scroll, and Cloudflare Pages Functions (`/functions/api/*`) with static JSON/JS fallbacks (`data/*.json`, `data/snapshot.js`).

## Project Structure

- `index.html` — Home page featuring the preserved 118-frame scroll-scrubbed portrait sequence, pinned GitHub projects, achievements preview, and Digital Life snapshot.
- `about.html` — Bio, education timeline, Passionate / Professional / Support focus areas, and Certifications, Achievements & Co-Curricular Works (`#certifications`).
- `projects.html` — Pinned and public repositories synced directly from GitHub with language filters.
- `digital-life.html` — Live Last.fm scrobbles, tabbed Spotify playlist embeds, Trakt movies/ratings/TV shows, Hardcover bookshelf, and GitHub activity.
- `gallery.html` — Photography and visual pins synced directly from Pinterest.
- `contact.html` — Direct Mail/Copy email actions, Discord, social links, and website-themed Google Form (`Wanna send a note?`).
- `functions/api/` — Cloudflare Pages edge functions:
  - `lastfm.js` (`/api/lastfm`) — Live scrobble updates (with public RSS bridge + iTunes artwork fallback)
  - `trakt.js` (`/api/trakt`) — Instant watched/rated movies & TV shows (`TRAKT_CLIENT_ID`)
  - `books.js` (`/api/books`) — Hardcover shelves, covers & star ratings (`HARDCOVER_API_TOKEN`)
  - `activities.js` & `cert-image.js` (`/api/activities`, `/api/cert-image`) — Google Sheet achievements + cached Google Drive certificate previews (`ACTIVITIES_SHEET_CSV_URL`)
  - `github.js` (`/api/github`) — Pinned projects, repositories, and recent activity
  - `pinterest.js` (`/api/pinterest`) — Pinterest photography RSS feed
  - `spotify.js` (`/api/spotify`) — Public Spotify playlist discovery
  - `contact.js` (`/api/contact`) — Server-verified contact form proxy to Google Forms (`GOOGLE_FORM_ID`)
- `data/` — Static JSON snapshots & `data/snapshot.js` for GitHub Pages / offline `file://` portability.
- `assets/certs/` — First-party cached certificate images synced from Google Drive.
- `scripts/` — `dev_server.py` (local preview server at `http://127.0.0.1:8765`), and `sync_feeds.py` (used by `.github/workflows/sync-feeds.yml`).

## Previewing Locally

Run the local development server so `/api/lastfm`, `/api/trakt`, `/api/books`, `/api/activities`, `/api/cert-image`, `/api/github`, `/api/pinterest`, `/api/spotify`, and `/api/contact` run locally using `.dev.vars` (dotfiles remain blocked over HTTP):

```bash
python scripts/dev_server.py
```

Then open `http://127.0.0.1:8765/` in your browser.

## Hosting on Cloudflare Pages (24/7 Live Sync)

To keep all `/api/*` endpoints updating live 24/7 without running anything on your PC:

1. **Do NOT use browser drag-and-drop Direct Upload** — Cloudflare dashboard drag-and-drop ignores the `functions/` folder.
2. Push this project to a GitHub repository (`.gitignore` already excludes `.dev.vars` so secrets are never pushed).
3. In **Cloudflare Dashboard → Workers & Pages → Create → Pages → Connect to Git**, select your repo with:
   - **Build command:** *(leave blank)*
   - **Build output directory:** `.`
   *(Alternatively, deploy from terminal via `npx wrangler pages deploy .`, which also bundles `functions/`.)*
4. In **Cloudflare Dashboard → Pages → Your Project → Settings → Environment variables**, add:
   - `TRAKT_CLIENT_ID` — From `https://trakt.tv/oauth/applications`
   - `HARDCOVER_API_TOKEN` — Read-only personal key from `https://hardcover.app/account/api`
   - `ACTIVITIES_SHEET_CSV_URL` — Published Google Sheet CSV link (`File → Share → Publish to web → CSV`)
   - `LASTFM_API_KEY` — *(Optional)* From `https://www.last.fm/api/account/create` (Pro accounts)
   - `TMDB_API_KEY` — *(Optional)* Poster fallback
   - `GITHUB_TOKEN` — *(Optional, recommended)* Read-only token for GraphQL pinned repos and higher rate limits
5. Redeploy once after saving environment variables.

## GitHub Actions Static Snapshot Sync (Optional Backup / GitHub Pages)

In **GitHub Repo → Settings → Secrets and variables → Actions**, add the same keys (`TRAKT_CLIENT_ID`, `HARDCOVER_API_TOKEN`, `ACTIVITIES_SHEET_CSV_URL`, optional `LASTFM_API_KEY`, `TMDB_API_KEY`).  
The workflow in `.github/workflows/sync-feeds.yml` runs every 6 hours to refresh `data/*.json`, `data/snapshot.js`, and `assets/certs/`.

## Updating Spotify Playlists

Public playlists are synced into `data/spotify.json` by `scripts/sync_feeds.py` (`SPOTIFY_PROFILE_URL`), or you can pin tracks/albums directly inside `"embeds"` in `data/spotify.json`.
