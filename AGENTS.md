# Stillroom — Quiet Personal Reading Room

Local-first calm reading room unifying chosen Substack newsletters, X writers, and Instagram accounts under plain-English filtering, accessible on desktop and phone over local Wi-Fi.

## Stack & Layout
- Pure Node 22 ESM (`server.mjs`, `lib/store.mjs`, `lib/fetchers.mjs`, `lib/filter-engine.mjs`) — zero heavy build step.
- Editorial static UI (`public/index.html`, `public/styles.css`, `public/app.js`) following `E:\t3\UI-DESIGN.md` and `E:\t3\tools\unslop\skills\unslop\SKILL.md`.
- Persistent JSON store at `data/store.json` (atomic writes).

## Never List (Blocks Release)
1. **Never fabricate or mock posts as live data:** If a source (especially Instagram) blocks unauthenticated lookup, surface an honest status message instead of fake posts.
2. **Never display social-media vanity metrics or noise:** No like counts, retweet counts, comment counts, follower counts, notification badges, or infinite-scroll filler.
3. **Never write unescaped user/feed HTML directly into the DOM:** Always sanitize article HTML on the server and escape all plain-text fields before rendering.
4. **Never break desktop (`1440px`) or phone (`390px`) layout in Light or Dark mode:** Zero horizontal overflow, readable contrast (>=4.5:1), and real working theme toggle.
5. **Never block the UI on slow upstream fetches:** Cap every external network or Grok CLI call at 25s and gracefully preserve previously synced items on timeout.

## Run
- `node E:\t3\projects\quiet-reader\server.mjs` (default port `4310`, binds `0.0.0.0` for LAN phone access).
