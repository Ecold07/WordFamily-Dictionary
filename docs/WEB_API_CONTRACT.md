# WordFamily Web API Contract (`wordfamily.encold.net`)

This document is the shared interface contract between the **frontend** (`web/public/`, built and maintained with Antigravity) and the **backend / exporters** (`scripts/export_open_db.py`, `scripts/export_mdx.py`, `web/d1/`, `web/worker.js`, `web/wrangler.jsonc`, `web/tests/`, built with Codex).

## 1. Deployment Target & Architecture

- **Custom domain**: `https://wordfamily.encold.net/`
- **Worker name**: `encold-dict` (standalone Cloudflare Worker on **Workers Free** tier)
- **Assets**: Workers Static Assets (`"directory": "./public"`, `"binding": "ASSETS"`, `"run_worker_first": ["/api/*"]`)
- **Database**: Cloudflare **D1 Free** (binding: `DICT_DB`, target size ~120–250 MB for `--tier core`, well under the 5 GB limit)
- **Rate limit**: `DICT_LIMIT` (e.g. `120` requests / `60` seconds per IP on `/api/*`)
- **Observability**: `observability.enabled: true`, `observability.logs.enabled: true`, `observability.traces.enabled: true`
- **Compatibility date**: current date when deployed (e.g. `2026-12-31`)
- **No `workers_dev` or `preview_urls`** in production (`false`).

---

## 2. Pure-Open License Profile (`--profile open`)

Public web endpoints and downloadable releases **MUST** exclude non-commercial or redistribution-uncertain sources.

| Status | Source IDs | License |
|---|---|---|
| **ALLOWED** | `OD` (Open Dictionary 2.0), `EN` (Wiktionary EN), `ZH` (Wiktionary ZH), `WT` (EN Wiktionary zh translations), `MN` (MorphyNet), `WN` (OEWN 2026), `NA` (NAER 生命科学术语), `NC` (NCI Thesaurus 26.11e), `GO` (Gene Ontology), `SO` (Sequence Ontology), `WF` (WordFamily editorial) | CC BY 4.0 / CC BY-SA 4.0 / CC BY-SA 3.0 / OGDL 1.0 |
| **EXCLUDED** | `ML` (MorphoLEX — CC BY-NC-SA 4.0), `EC` (ECDICT — unconfirmed mixed raw redistribution) | **Never export to D1, `demo-data.js`, or public Releases** |

- Do **NOT** append the UI suffix `（含机器生成内容）` inside entry JSON or HTML headings. Disclose Open Dictionary 2.0's machine-generated content and CC BY-SA 4.0 attribution clearly in the page footer, `Sources.txt`, and `DATA_LICENSES.md`.

---

## 3. Recommended D1 Schema (1 Row Read per Entry Lookup)

```sql
CREATE TABLE IF NOT EXISTS meta (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL
);

-- Denormalized entry JSON keyed by lowercase headword for O(1) single-row reads
CREATE TABLE IF NOT EXISTS entries_doc (
  w_lower TEXT PRIMARY KEY,
  headword TEXT NOT NULL,
  zh_brief TEXT NOT NULL DEFAULT '',
  pos_brief TEXT NOT NULL DEFAULT '',
  has_family INTEGER NOT NULL DEFAULT 0,
  has_seg INTEGER NOT NULL DEFAULT 0,
  freq_rank INTEGER NOT NULL DEFAULT 999999,
  payload_json TEXT NOT NULL
);

-- Case-insensitive prefix lookup table (en) + brief zh substring index
CREATE TABLE IF NOT EXISTS suggest_idx (
  w_lower TEXT PRIMARY KEY,
  headword TEXT NOT NULL,
  zh_brief TEXT NOT NULL DEFAULT '',
  pos_brief TEXT NOT NULL DEFAULT '',
  kind TEXT NOT NULL DEFAULT 'word', -- 'word' | 'morpheme'
  has_family INTEGER NOT NULL DEFAULT 0,
  has_seg INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0   -- higher = ranked first (OD core, WF, scientific, shorter)
);
CREATE INDEX IF NOT EXISTS idx_suggest_prefix ON suggest_idx(w_lower, score DESC);

-- Inflected form -> base lemma redirect (e.g. "studies" -> "study")
CREATE TABLE IF NOT EXISTS aliases_idx (
  form_lower TEXT NOT NULL,
  lemma_lower TEXT NOT NULL,
  headword TEXT NOT NULL,
  kind TEXT NOT NULL,
  PRIMARY KEY (form_lower, lemma_lower)
);

-- Curated morphemes (122+ from data/processed/parts.tsv + open prefixes/suffixes)
CREATE TABLE IF NOT EXISTS morpheme_list (
  part TEXT PRIMARY KEY,
  kind TEXT NOT NULL,      -- '前缀' | '组合形式' | '词根' | '后缀'
  category TEXT NOT NULL,
  gloss TEXT NOT NULL,
  member_count INTEGER NOT NULL DEFAULT 0,
  examples_json TEXT NOT NULL DEFAULT '[]'
);

CREATE TABLE IF NOT EXISTS morpheme_members (
  part TEXT NOT NULL,
  w_lower TEXT NOT NULL,
  headword TEXT NOT NULL,
  zh_brief TEXT NOT NULL DEFAULT '',
  has_family INTEGER NOT NULL DEFAULT 0,
  score INTEGER NOT NULL DEFAULT 0,
  PRIMARY KEY (part, w_lower)
);
CREATE INDEX IF NOT EXISTS idx_mm_part_score ON morpheme_members(part, score DESC);
```

---

## 4. JSON API Endpoints

All endpoints return `application/json; charset=utf-8` with `X-Content-Type-Options: nosniff`.
Apply bot filtering, rate limiting (`DICT_LIMIT`), and `Cache-Control: public, max-age=86400, s-maxage=86400` on cacheable GET responses (via `caches.default` or Workers Cache API).

### 4.1 `GET /api/dict/stats`

```json
{
  "mode": "live",
  "profile": "open",
  "tier": "core",
  "entries": 245000,
  "chinese": 190000,
  "segmented": 115000,
  "family": 120000,
  "morphemes": 122,
  "updatedAt": "2026-12-31",
  "downloads": {
    "releasesUrl": "https://github.com/Ecold07/WordFamily-Dictionary/releases",
    "mdx": "https://github.com/Ecold07/WordFamily-Dictionary/releases/latest",
    "yomitan": "https://github.com/Ecold07/WordFamily-Dictionary/releases/latest",
    "stardict": "https://github.com/Ecold07/WordFamily-Dictionary/releases/latest",
    "macosGuide": "https://github.com/Ecold07/WordFamily-Dictionary#从零构建与安装"
  }
}
```

### 4.2 `GET /api/dict/suggest?q=<str>&limit=12`

Supports:
- English prefix match (`q=unpred` → `unpredictable`, `unpredictability`, ...)
- Inflected form lookup via `aliases_idx` (`kind: "alias"`, `target: "study"`)
- Affix / morpheme lookup (`q=bio-`, `q=-able`)
- Chinese substring reverse lookup (`q=磷酸化` → `phosphorylation`, `dephosphorylation`, ...)

`limit` clamped to `1..25` (default `12`).

```json
{
  "query": "pred",
  "items": [
    {
      "w": "predict",
      "zh": "预测；预言",
      "pos": "v.",
      "kind": "word",
      "target": "predict",
      "hasFamily": true,
      "hasSeg": false
    }
  ]
}
```

### 4.3 `GET /api/dict/entry?w=<str>`

Lookup order:
1. Exact lowercase match in `entries_doc`.
2. If absent, check `aliases_idx` and return the lemma entry with `matchedFrom: "<original q>"`.
3. If still absent, return HTTP `404`:
   ```json
   { "error": "not_found", "query": "...", "suggestions": ["..."] }
   ```

Success HTTP `200` schema:
```json
{
  "headword": "unpredictability",
  "matchedFrom": null,
  "ipa": { "uk": "/ˌʌn.prɪˌdɪk.təˈbɪl.ɪ.ti/", "us": "/ˌʌn.prɪˌdɪk.təˈbɪl.ə.t̬i/", "gen": "" },
  "core": [{ "pos": "n.", "gloss": "不可预测性", "src": "WF" }],
  "details": [{ "pos": "n.", "gloss": "不可预测性", "expl": "...", "usage": "...", "prio": "core" }],
  "extraZh": [{ "src": "ZH", "items": [{ "pos": "n.", "gloss": "..." }] }],
  "enDefs": [{ "src": "WN", "pos": "n.", "gloss": "...", "code": "" }],
  "examples": [{ "en": "...", "zh": "...", "src": "OD" }],
  "lemma": [{ "w": "run", "gloss": "跑；运行", "kinds": ["现在分词"] }],
  "forms": [{ "w": "running", "kinds": ["现在分词"] }],
  "morphemes": [
    { "part": "un-", "kind": "前缀", "gloss": "否定；逆转动作", "clickable": true },
    { "part": "predict", "kind": "词干", "gloss": "预测", "clickable": true }
  ],
  "family": {
    "parents": [{ "w": "unpredictable", "gloss": "不可预测的" }],
    "path": ["predict", "predictable", "unpredictable", "unpredictability"],
    "children": [],
    "peers": ["prediction", "predictor", "predictive", "predictably", "predictability"],
    "graph": {
      "nodes": [
        { "id": "predict", "label": "predict", "role": "ancestor", "gloss": "预测" },
        { "id": "unpredictability", "label": "unpredictability", "role": "current", "gloss": "不可预测性" }
      ],
      "edges": [
        { "source": "predict", "target": "predictable", "affix": "-able" }
      ]
    }
  },
  "relations": {
    "synonym": ["..."],
    "antonym": ["..."],
    "hypernym": ["..."],
    "alternative_form": ["..."]
  },
  "collocations": ["..."],
  "etymology": { "body": "...", "src": "EN" },
  "notes": [{ "kind": "hint", "body": "..." }],
  "sources": ["OD", "EN", "WN", "MN", "WF"]
}
```

### 4.4 `GET /api/dict/morphemes`

```json
{
  "items": [
    {
      "part": "bio-",
      "kind": "组合形式",
      "category": "生医与科学词根/组合形式",
      "gloss": "生命；生物",
      "count": 124,
      "examples": ["biology", "bioinformatics", "biochemistry"]
    }
  ]
}
```

### 4.5 `GET /api/dict/morpheme?m=<str>&limit=60`

`limit` clamped to `1..120` (default `60`).

```json
{
  "part": "bio-",
  "kind": "组合形式",
  "category": "生医与科学词根/组合形式",
  "gloss": "生命；生物",
  "members": [
    { "w": "bioinformatics", "zh": "生物信息学", "hasFamily": true }
  ]
}
```

### 4.6 `GET /api/dict/enrich?w=<str>&type=papers|collocations|wiki|audio`

Input guards: `w` must be 1–80 chars, no `@`, no 8+ consecutive digits. Timeout upstream fetches at 8s with `AbortSignal.timeout(8000)`. Cache results for 24h (`Cache-Control: public, max-age=86400`).

- **`type=papers`** (Europe PMC + OpenAlex):
  ```json
  {
    "type": "papers",
    "word": "phosphorylation",
    "items": [
      {
        "title": "...",
        "snippet": "...",
        "journal": "Nature",
        "year": 2025,
        "citations": 42,
        "doi": "10.1038/...",
        "url": "https://doi.org/10.1038/...",
        "source": "Europe PMC"
      }
    ]
  }
  ```
- **`type=collocations`** (Datamuse API):
  ```json
  {
    "type": "collocations",
    "word": "prediction",
    "modifiers": ["accurate", "statistical"],
    "nouns": ["model", "error"],
    "triggers": ["forecast", "probability"],
    "related": ["predict", "predictive"]
  }
  ```
- **`type=wiki`** (Wikipedia REST EN + ZH):
  ```json
  {
    "type": "wiki",
    "word": "glycolysis",
    "en": { "title": "Glycolysis", "extract": "...", "thumbnail": "https://...", "url": "https://en.wikipedia.org/wiki/Glycolysis" },
    "zh": { "title": "糖酵解", "extract": "...", "thumbnail": null, "url": "https://zh.wikipedia.org/wiki/糖酵解" }
  }
  ```
- **`type=audio`** (Free Dictionary API):
  ```json
  {
    "type": "audio",
    "word": "predict",
    "phonetics": [{ "text": "/prɪˈdɪkt/", "audio": "https://api.dictionaryapi.dev/media/pronunciations/en/predict-us.mp3", "region": "us" }],
    "extraDefs": [{ "pos": "verb", "def": "...", "example": "..." }]
  }
  ```

---

## 5. Dual-Agent File Ownership Map

| Owner | Files (DO NOT edit the other agent's files) |
|---|---|
| **Antigravity** | `docs/WEB_API_CONTRACT.md`, `docs/CODEX_BACKEND_BRIEF.md`, `web/public/*`, `.gitignore` |
| **Codex (GPT)** | `scripts/export_open_db.py`, `scripts/export_mdx.py`, `scripts/export_yomitan.py`, `scripts/export_stardict.py`, `src/simplify_py.py` (optional cross-platform `opencc` fallback), `web/d1/schema.sql`, `web/worker.js`, `web/wrangler.jsonc`, `web/tests/*` |

Shared contract changes must be documented in `docs/WEB_API_CONTRACT.md` first.
