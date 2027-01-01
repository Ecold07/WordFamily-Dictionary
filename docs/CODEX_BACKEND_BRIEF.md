# Codex Backend & Offline Exporter Task Brief

You are working on the backend and cross-platform offline exporters for **WordFamily** (`https://wordfamily.encold.net/`), collaborating in parallel with Antigravity (who owns the frontend in `web/public/` and the `encold.net/tools` entry card).

## Read First
1. Read `docs/WEB_API_CONTRACT.md` in full — treat every route, JSON key, status code, and D1 schema column as a hard contract.
2. Inspect existing repo scripts: `src/ingest.py`, `src/enrich.py`, `src/prepare.py`, `src/render.py`, `data/processed/parts.tsv`, `templates/style.css`, and `DATA_LICENSES.md`.

## File Ownership (Do Not Edit Frontend)
- **You own**:
  - `web/d1/schema.sql`
  - `web/worker.js`
  - `web/wrangler.jsonc`
  - `web/tests/worker.test.mjs`
  - `scripts/export_open_db.py`
  - `scripts/export_mdx.py`
  - `scripts/export_yomitan.py`
  - `scripts/export_stardict.py`
  - Optional: `src/ingest.py` / `src/prepare.py` **only** to add `--profile open` / `--tier core` helpers and pure-Python `opencc` fallback for `build/simplify` on Linux/Windows.
- **Do NOT edit**: `web/public/*`, `docs/WEB_API_CONTRACT.md`, `docs/CODEX_BACKEND_BRIEF.md`.

## Deliverables

### 1. Pure-Open Core Exporter (`scripts/export_open_db.py` + `web/d1/schema.sql`)
- Read `data/database/WordFamily.sqlite` (read-only / `?immutable=1`).
- Enforce `--profile open`: strictly **exclude** `EC` (ECDICT) and `ML` (MorphoLEX). Allowed: `OD`, `EN`, `ZH`, `WT`, `MN`, `WN`, `NA`, `NC`, `GO`, `SO`, `WF`.
  - Add an automated assertion verifying zero `EC` or `ML` strings appear in `sources`, `src`, or `payload_json` fields.
- Enforce `--tier core` (target ~150k–280k headwords, SQL dump < 250 MB / D1 Free compatible):
  - Include: all `OD` entries, all `WF` entries/morphemes, all `NA`/`NC`/`GO`/`SO` entries, all `ZH`/`WT` entries with Chinese glosses, all `MN` derivation-connected bases/derived words in the selected set, and common `WN`/`EN` entries with IPA or etymology or high-frequency inflections (capped cleanly to stay well under D1 Free 5 GB).
- Generate:
  - `web/d1/schema.sql` matching `docs/WEB_API_CONTRACT.md`.
  - Chunked SQL import files under `web/d1/chunks/` (gitignored!) sized safely for `wrangler d1 execute --file=...` (e.g. 5–10 MB per chunk) PLUS a small `web/d1/seed.sql` (< 500 KB) for instant local Miniflare / Wrangler dev testing.
  - Print exact summary counts (`entries`, `chinese`, `segmented`, `family`, `morphemes`, `aliases`, total bytes).

### 2. Standalone Cloudflare Worker (`web/worker.js` + `web/wrangler.jsonc`)
- Config:
  - `name`: `"encold-dict"`
  - `main`: `"worker.js"`
  - `compatibility_date`: `"2026-12-31"` (or current date)
  - `workers_dev`: `false`, `preview_urls`: `false`
  - `routes`: `[{ "pattern": "wordfamily.encold.net", "custom_domain": true }]`
  - `assets`: `{ "directory": "./public", "binding": "ASSETS", "run_worker_first": ["/api/*"] }`
  - `d1_databases`: `[{ "binding": "DICT_DB", "database_name": "wordfamily-dict", "database_id": "<PLACEHOLDER_UNTIL_CREATED>" }]`
  - `ratelimits`: `[{ "name": "DICT_LIMIT", "namespace_id": "68181", "simple": { "limit": 120, "period": 60 } }]`
  - `observability`: `{ "enabled": true, "head_sampling_rate": 1, "logs": { "enabled": true, "head_sampling_rate": 1, "invocation_logs": true }, "traces": { "enabled": true, "head_sampling_rate": 0.1 } }`
- Implement all 6 endpoints from `docs/WEB_API_CONTRACT.md`:
  - `GET /api/dict/stats`
  - `GET /api/dict/suggest?q=&limit=`
  - `GET /api/dict/entry?w=` (single-row D1 lookup + alias fallback + 404 with suggestions)
  - `GET /api/dict/morphemes`
  - `GET /api/dict/morpheme?m=&limit=`
  - `GET /api/dict/enrich?w=&type=papers|collocations|wiki|audio` (proxy + edge cache 24h + 8s timeout + strict input validation + graceful partial failure)
- Security & Free-tier hardening:
  - Reject abusive scraper User-Agents and probe paths (`/.env`, `/.git`, `..`).
  - Rate limit all `/api/*` requests with `DICT_LIMIT`.
  - Edge-cache successful GET responses (`Cache-Control: public, max-age=86400, s-maxage=86400`).
  - Add `X-Content-Type-Options: nosniff` and safe `User-Agent` header for upstream academic APIs (Europe PMC, OpenAlex, Wikimedia).
  - Zero hardcoded secrets, zero personal paths.

### 3. Cross-Platform Offline Exporters (`scripts/export_mdx.py`, `scripts/export_yomitan.py`, `scripts/export_stardict.py`)
- All read the pure-open core export (`--profile open --tier core`) so outputs are legally distributable on GitHub Releases under CC BY-SA 4.0!
- Include `Sources.txt` + CC BY-SA 4.0 notice inside each output bundle.
- **MDX** (for Eudic / GoldenDict-ng / MDict): convert internal links to `entry://<headword>` and reuse `templates/style.css`. (If `writemdict` is unavailable in stdlib, emit clean MDict source `.txt` + clear packaging command.)
- **Yomitan** (browser hover lookup for Nature / PubMed / arXiv / PDF): valid `index.json` + `term_bank_*.json` zipped into `dist-open/WordFamily-open-core-yomitan.zip` with structured definitions, IPA, morpheme breakdown, and family links.
- **StarDict** (Kindle / KoReader): valid `.ifo` + `.idx` + `.dict.dz` (or `.dict`) under `dist-open/stardict/`.

### 4. Automated Verification (`web/tests/worker.test.mjs`)
- Test all 6 API routes with mock D1 + mock upstream `fetch`:
  - Entry lookup (exact, case-insensitive, alias redirect, 404 suggestions).
  - Suggest (prefix, affix, Chinese substring, limit clamping).
  - Morphemes list & member lookup.
  - Enrich input validation (`@` rejected, long input rejected, invalid `type` returns 400), upstream timeout/failure graceful fallback, response shape matches contract.
  - Bot/probe path blocking returns 403.
- Verify `scripts/export_open_db.py` emits zero `EC` or `ML` entries.
- Do **NOT** deploy to production Cloudflare or modify DNS until the user explicitly approves deployment.

## Handoff Checklist
When finished, report:
1. Summary of exported `--profile open --tier core` counts and byte sizes.
2. Exact test commands and results (`node --test web/tests/worker.test.mjs`, exporter assertions, offline archive sizes).
3. Exact commands for the user to create the D1 DB, upload chunks, and deploy `encold-dict` when ready.
