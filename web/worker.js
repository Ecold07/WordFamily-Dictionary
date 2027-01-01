// WordFamily open/core. Each exact lookup reads one document, including its graph.
const DAY = "public, max-age=86400, s-maxage=86400";
const AGENT = "WordFamily/1.0 (https://wordfamily.encold.net/; https://github.com/Ecold07/WordFamily-Dictionary)";
const BOT = /scrapy|sqlmap|nikto|masscan|zgrab|dirbuster|gobuster|bytespider|httrack|python-requests|go-http-client|semrushbot|ahrefsbot|mj12bot|dotbot|petalbot|claudebot|gptbot|curl\/|wget\//i;
const UTF8 = new TextEncoder();
const HAN_ALL = /[\u3400-\u9fff]/gu;
const ASSET_CACHE = new WeakMap();
const ENTRY_MASK = 2047;
const SMALL_MASK = 255;

function fnv1a32(str) {
  let h = 0x811c9dc5;
  for (const b of UTF8.encode(str)) {
    h = Math.imul(h ^ b, 0x01000193) >>> 0;
  }
  return h;
}

function hexUtf8(str) {
  let out = "";
  for (const b of UTF8.encode(str)) out += b.toString(16).padStart(2, "0");
  return out;
}

async function assetJson(env, relPath) {
  const res = await env.ASSETS.fetch(new Request("https://assets.local/_data/" + relPath));
  if (!res.ok) return null;
  return res.json();
}

async function cachedAssetJson(env, relPath) {
  let store = ASSET_CACHE.get(env.ASSETS);
  if (!store) {
    store = new Map();
    ASSET_CACHE.set(env.ASSETS, store);
  }
  if (store.has(relPath)) return store.get(relPath);
  const promise = assetJson(env, relPath).catch(() => null);
  store.set(relPath, promise);
  const val = await promise;
  if (val === null) store.delete(relPath);
  return val;
}

async function staticDoc(env, key) {
  const bucket = (fnv1a32(key) & ENTRY_MASK).toString(16).padStart(3, "0");
  const map = await assetJson(env, `e/${bucket}.json`);
  return map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
}

async function staticAlias(env, key) {
  const bucket = (fnv1a32(key) & SMALL_MASK).toString(16).padStart(2, "0");
  const map = await assetJson(env, `a/${bucket}.json`);
  return map && Object.prototype.hasOwnProperty.call(map, key) ? map[key] : null;
}

function tupleSuggestion(tup, from = null) {
  const [hw, zh, pos, flags] = tup;
  return {
    w: from || hw,
    zh,
    pos,
    kind: from ? "alias" : (flags & 4) ? "morpheme" : "word",
    target: hw,
    hasFamily: Boolean(flags & 2),
    hasSeg: Boolean(flags & 1),
  };
}

function priorExact(rows, k) {
  const exact = [];
  const rest = [];
  for (const r of rows) {
    if (r[0].toLowerCase() === k) exact.push(r);
    else rest.push(r);
  }
  return exact.concat(rest);
}

async function staticSuggest(env, query, n) {
  const k = query.toLowerCase();
  const hanMatches = k.match(HAN_ALL);
  if (hanMatches) {
    const zhot = (await cachedAssetJson(env, "zhot.json")) || {};
    let chosen = hanMatches[0];
    let bestCount = Infinity;
    for (const ch of new Set(hanMatches)) {
      if (!Object.prototype.hasOwnProperty.call(zhot, ch)) {
        chosen = ch;
        bestCount = -1;
        break;
      }
      if (zhot[ch] < bestCount) {
        chosen = ch;
        bestCount = zhot[ch];
      }
    }
    const cp = chosen.codePointAt(0);
    let rows;
    if (bestCount === -1) {
      const bucket = (cp & SMALL_MASK).toString(16).padStart(2, "0");
      const map = await assetJson(env, `z/${bucket}.json`);
      rows = (map && map[chosen]) || [];
    } else {
      rows = (await assetJson(env, `zh/${cp.toString(16)}.json`)) || [];
    }
    const exact = [];
    const partial = [];
    for (const r of rows) {
      if (r[1] === k) exact.push(r);
      else if (r[1].includes(k)) partial.push(r);
      if (exact.length >= n) break;
    }
    return exact.concat(partial).slice(0, n).map((r) => tupleSuggestion(r));
  }

  const chars = Array.from(k);
  const prefixTask = (async () => {
    if (chars.length === 1) {
      const s1 = (await cachedAssetJson(env, "s1.json")) || {};
      return priorExact(s1[k] || [], k);
    }
    const p2 = chars.slice(0, 2).join("");
    const s2 = await assetJson(env, `s2/${hexUtf8(p2)}.json`);
    if (!s2) return [];
    if (chars.length === 2) {
      return priorExact(s2.s ? s2.top || [] : s2.r || [], k);
    }
    let pool;
    if (s2.s) {
      const p3 = chars.slice(0, 3).join("");
      const s3 = await assetJson(env, `s3/${hexUtf8(p3)}.json`);
      pool = s3?.r || [];
    } else {
      pool = s2.r || [];
    }
    return priorExact(pool.filter((r) => r[0].toLowerCase().startsWith(k)), k);
  })();

  const [rows, alias] = await Promise.all([prefixTask, staticAlias(env, k)]);
  const items = rows.slice(0, n).map((r) => tupleSuggestion(r));
  if (alias) {
    const [, hw, zh, pos, flags, score] = alias;
    const first = rows[0];
    const keepFirst = first && (first[0].toLowerCase() === k || first[4] > score);
    items.splice(keepFirst ? 1 : 0, 0, tupleSuggestion([hw, zh, pos, flags, score], query));
  }
  return items.slice(0, n);
}

async function staticLookup(env, word) {
  const k = word.toLowerCase();
  const direct = await staticDoc(env, k);
  if (direct) return json(entry(direct));
  const alias = await staticAlias(env, k);
  if (alias) {
    const targetDoc = await staticDoc(env, alias[0]);
    if (targetDoc) return json(entry(targetDoc, word));
  }
  let items = await staticSuggest(env, word, 6);
  const chars = Array.from(word);
  if (!items.length && chars.length > 2) {
    items = await staticSuggest(env, chars.slice(0, Math.min(3, chars.length - 1)).join(""), 6);
  }
  return json({ error: "not_found", query: word, suggestions: [...new Set(items.map((i) => i.target))] }, 404);
}

async function staticMorphemes(env) {
  const data = await assetJson(env, "morphemes.json");
  if (!data) return json({ error: "unavailable" }, 503);
  return json(data);
}

async function staticMorpheme(env, part, n) {
  const h = fnv1a32(part).toString(16).padStart(8, "0");
  const data = await assetJson(env, `m/${h}.json`);
  if (!data || data.part !== part) return json({ error: "not_found", query: part }, 404);
  return json({
    part: data.part,
    kind: data.kind,
    category: data.category,
    gloss: data.gloss,
    members: data.members.slice(0, n).map(([w, zh, hf]) => ({ w, zh, hasFamily: Boolean(hf) })),
  });
}

function json(body, status = 200, extra = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "X-Content-Type-Options": "nosniff",
      "Cache-Control": status === 200 ? DAY : "no-store",
      ...extra,
    },
  });
}

function probe(path) {
  try {
    for (let i = 0; i < 2; i++) path = decodeURIComponent(path);
  } catch {
    return true;
  }
  return path.includes("..") || /[/\\]\.(?:env|git)/i.test(path);
}

function limit(value, fallback, max) {
  const n = value?.trim() ? Number(value) : fallback;
  return Number.isFinite(n) ? Math.max(1, Math.min(max, Math.trunc(n))) : fallback;
}

function normal(s) {
  return (s || "").normalize("NFC").trim().replace(/\s+/g, " ").replace(/[‑‐]/g, "-").replace(/’/g, "'");
}

function statement(db, query, ...args) {
  const stmt = db.prepare(query);
  return args.length ? stmt.bind(...args) : stmt;
}

async function all(db, query, ...args) {
  return (await statement(db, query, ...args).all()).results;
}

function family(doc) {
  const f = doc.family;
  const graph = f?.graph;
  if (!graph?.nodes?.length) {
    const current = { id: doc.headword, label: doc.headword, role: "current", gloss: doc.core?.[0]?.gloss || "" };
    return { parents: [], path: [], children: [], peers: [], graph: { nodes: [current], edges: [] } };
  }
  // Support both a complete API document and the compact D1 representation.
  if (!Array.isArray(graph.nodes[0])) return f;
  const path = f.path;
  const parents = [], children = [], peers = [];
  const incoming = new Set(), outgoing = new Set();
  const edges = graph.edges.map(([a, b, affix]) => {
    if (b === 0) incoming.add(a);
    if (a === 0) outgoing.add(b);
    return { source: graph.nodes[a][0], target: graph.nodes[b][0], affix };
  });
  const nodes = graph.nodes.map(([id, gloss], i) => {
    const ancestor = path.includes(id) || incoming.has(i);
    const role = !i ? "current" : ancestor ? "ancestor" : outgoing.has(i) ? "child" : "peer";
    if (incoming.has(i)) parents.push({ w: id, gloss });
    if (outgoing.has(i)) children.push({ w: id, gloss });
    if (role === "peer") peers.push(id);
    return { id, label: id, role, gloss };
  });
  return { parents, path, children, peers, graph: { nodes, edges } };
}

function entry(row, matchedFrom = null) {
  const d = typeof row.payload_json === "string" ? JSON.parse(row.payload_json) : row;
  // English-only entries still need a useful heading, flashcard and note.
  // Preserve scientific identifiers in enDefs even after promotion.
  const enDefs = d.enDefs || [];
  const core = d.core || [];
  if (!core.length && enDefs.length) {
    const { pos, gloss, src, code } = enDefs[0];
    core.push({ pos, gloss, src });
    if (!code) enDefs.shift();
  }
  return {
    headword: d.headword, matchedFrom,
    ipa: { uk: "", us: "", gen: "", ...d.ipa },
    core, details: d.details || [], extraZh: d.extraZh || [],
    enDefs, examples: d.examples || [], lemma: d.lemma || [],
    forms: d.forms || [], morphemes: d.morphemes || [], family: family(d),
    relations: { synonym: [], antonym: [], hypernym: [], alternative_form: [], ...d.relations },
    collocations: d.collocations || [], etymology: d.etymology || { body: "", src: "" },
    notes: d.notes || [], sources: d.sources,
  };
}

function suggestion(row, from) {
  return {
    w: from || row.headword, zh: row.zh_brief, pos: row.pos_brief,
    kind: from ? "alias" : row.kind, target: row.headword,
    hasFamily: Boolean(row.has_family), hasSeg: Boolean(row.has_seg),
  };
}

async function suggest(db, query, n) {
  const k = query.toLowerCase();
  const han = k.match(/[\u3400-\u9fff]/u)?.[0];
  if (han) {
    // Probe just the postings for one character, then verify the whole substring.
    const rows = await all(db,
      "SELECT s.* FROM meta m CROSS JOIN json_each(m.value) j " +
      "JOIN suggest_idx s ON s.w_lower=j.value WHERE m.key>=? AND m.key<? " +
      "AND instr(s.zh_brief,?)>0 ORDER BY (s.zh_brief=?) DESC,s.score DESC,s.w_lower LIMIT ?",
      "zh/" + han + "/", "zh/" + han + "0", k, k, n);
    return rows.map(r => suggestion(r));
  }
  // A binary index range treats %, _ and similar characters literally.
  const [rows, alias] = await Promise.all([
    all(db, "SELECT * FROM suggest_idx WHERE w_lower>=? AND w_lower<? " +
        "ORDER BY (w_lower=?) DESC,score DESC,w_lower LIMIT ?", k, k + "\u{10ffff}", k, n),
    statement(db, "SELECT s.* FROM aliases_idx a JOIN suggest_idx s ON a.lemma_lower=s.w_lower " +
        "WHERE a.form_lower=? ORDER BY s.score DESC,s.w_lower LIMIT 1", k).first(),
  ]);
  const items = rows.map(r => suggestion(r));
  if (alias) {
    // A short inflected acronym (e.g. PR + ed) can itself be a common prefix.
    const first = rows[0];
    const keepFirst = first && (first.w_lower === k || first.score > alias.score);
    items.splice(keepFirst ? 1 : 0, 0, suggestion(alias, query));
  }
  return items.slice(0, n);
}

async function lookup(db, word) {
  const k = word.toLowerCase();
  const direct = await statement(db, "SELECT payload_json FROM entries_doc WHERE w_lower=?", k).first();
  if (direct) return json(entry(direct));
  const alias = await statement(db, "SELECT d.payload_json FROM aliases_idx a " +
      "JOIN entries_doc d ON d.w_lower=a.lemma_lower WHERE a.form_lower=? ORDER BY d.freq_rank LIMIT 1", k).first();
  if (alias) return json(entry(alias, word));
  let items = await suggest(db, word, 6);
  const chars = Array.from(word);
  if (!items.length && chars.length > 2) {
    items = await suggest(db, chars.slice(0, Math.min(3, chars.length - 1)).join(""), 6);
  }
  return json({ error: "not_found", query: word, suggestions: [...new Set(items.map(i => i.target))] }, 404);
}

async function morphemes(db) {
  const rows = await all(db, "SELECT * FROM morpheme_list ORDER BY rowid");
  return json({ items: rows.map(({ part, kind, category, gloss, member_count, examples_json }) => ({
    part, kind, category, gloss, count: member_count, examples: JSON.parse(examples_json),
  })) });
}

async function morpheme(db, part, n) {
  const info = await statement(db, "SELECT part,kind,category,gloss FROM morpheme_list WHERE part=?", part).first();
  if (!info) return json({ error: "not_found", query: part }, 404);
  const rows = await all(db, "SELECT headword,zh_brief,has_family FROM morpheme_members " +
    "WHERE part=? ORDER BY score DESC,w_lower LIMIT ?", part, n);
  return json({ ...info, members: rows.map(r => ({
    w: r.headword, zh: r.zh_brief, hasFamily: Boolean(r.has_family),
  })) });
}

const list = value => Array.isArray(value) ? value : [];
const text = value => typeof value === "string" ? value.trim() : "";

function https(value, hosts) {
  try {
    const u = new URL(value);
    if (u.protocol === "https:" && !u.username && !u.password && hosts.includes(u.host)) return u.href;
  } catch {}
  return null;
}

function decodeEntities(s) {
  return s
    .replace(/&#x([0-9a-f]+);/gi, (_, h) => {
      const cp = parseInt(h, 16);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&#(\d+);/g, (_, d) => {
      const cp = parseInt(d, 10);
      return cp <= 0x10ffff ? String.fromCodePoint(cp) : "";
    })
    .replace(/&nbsp;/gi, " ")
    .replace(/&quot;/gi, '"')
    .replace(/&apos;/gi, "'")
    .replace(/&lt;/gi, "<")
    .replace(/&gt;/gi, ">")
    .replace(/&amp;/gi, "&");
}

function cleanHtml(raw) {
  return decodeEntities(text(raw))
    .replace(/<\/?(?:p|div|br|li|tr|td|th|h[1-6])\b[^>]*>/gi, " ")
    .replace(/<\/?[a-zA-Z!][a-zA-Z0-9:-]*(?:\s[^>]*)?\/?>/g, "")
    .replace(/<[a-zA-Z][a-zA-Z0-9:-]*(?:\s[^>]*)?$/g, "")
    .replace(/\s+/g, " ")
    .trim();
}

function snippet(raw, word) {
  const s = cleanHtml(raw);
  if (!s) return "";
  const idx = s.toLowerCase().indexOf(word.toLowerCase());
  let start = idx < 0 ? 0 : Math.max(0, idx - 85);
  if (start > 0 && s[start - 1] !== " ") {
    const sp = s.indexOf(" ", start);
    if (sp !== -1 && (idx < 0 || sp < idx)) start = sp + 1;
  }
  let end = Math.min(s.length, start + 210);
  if (end < s.length && s[end] !== " ") {
    const sp = s.lastIndexOf(" ", end);
    if (sp > start + 40 && (idx < 0 || sp >= idx + word.length)) end = sp;
  }
  return (start > 0 ? "…" : "") + s.slice(start, end) + (end < s.length ? "…" : "");
}

async function papers(word, get, env) {
  const [pmc, alex] = await Promise.all([
    get("https://www.ebi.ac.uk/europepmc/webservices/rest/search", {
      query: '"' + word + '"', resultType: "core", pageSize: 4, format: "json",
    }),
    get("https://api.openalex.org/works", {
      search: word, "per-page": 4, select: "title,doi,publication_year,cited_by_count,primary_location",
    }, env.OPENALEX_API_KEY ? { Authorization: "Bearer " + env.OPENALEX_API_KEY } : {}),
  ]);
  const items = [], seen = new Set();
  const wl = word.toLowerCase();
  for (const [source, results] of [
    ["Europe PMC", pmc?.resultList?.result], ["OpenAlex", alex?.results],
  ]) {
    for (const p of list(results)) {
      const rawTitle = text(p?.title);
      const rawAbs = text(p?.abstractText);
      const title = cleanHtml(rawTitle);
      if (!title) continue;
      const abs = cleanHtml(rawAbs);
      if (/<[^>]+>|&lt;\/?[a-zA-Z]/i.test(rawTitle + rawAbs)) {
        const rawCombined = (rawTitle + " " + rawAbs).toLowerCase();
        const cleanCombined = (title + " " + abs).toLowerCase();
        if (rawCombined.includes(wl) && !cleanCombined.includes(wl)) continue;
      }
      const doi = text(p.doi).replace(/^https?:\/\/(?:dx\.)?doi\.org\//i, "");
      const id = (doi || title).toLowerCase();
      if (seen.has(id)) continue;
      seen.add(id);
      let url = "";
      if (/^10\.\d+\/\S+$/.test(doi)) url = "https://doi.org/" + doi;
      else if (p.pmcid) url = "https://europepmc.org/article/PMC/" + encodeURIComponent(p.pmcid);
      else if (p.id) url = "https://europepmc.org/article/MED/" + encodeURIComponent(p.id);
      const citations = p.citedByCount ?? p.cited_by_count;
      items.push({
        title, snippet: snippet(abs, word),
        journal: cleanHtml(p.journalTitle || p.journalInfo?.journal?.title || p.primary_location?.source?.display_name),
        year: Number(p.pubYear || p.publication_year) || null,
        citations: citations == null ? null : Number(citations), doi, url, source,
      });
    }
  }
  return { items: items.slice(0, 5) };
}

async function collocations(word, get) {
  const groups = { modifiers: "rel_jjb", nouns: "rel_jja", triggers: "rel_trg", related: "ml" };
  const pairs = await Promise.all(Object.entries(groups).map(async ([name, param]) => {
    const data = await get("https://api.datamuse.com/words", { [param]: word, max: 10 });
    return [name, list(data).map(x => text(x?.word)).filter(Boolean).slice(0, 10)];
  }));
  return Object.fromEntries(pairs);
}

async function wiki(word, get, env) {
  async function summary(lang, title) {
    const host = lang + ".wikipedia.org";
    const slug = encodeURIComponent(title.replace(/\s+/g, "_"));
    const d = await get("https://" + host + "/api/rest_v1/page/summary/" + slug);
    if (!text(d?.extract) || d.type === "disambiguation") return null;
    return {
      title: text(d.title) || title, extract: d.extract.slice(0, 320) + (d.extract.length > 320 ? "…" : ""),
      thumbnail: https(d.thumbnail?.source, ["upload.wikimedia.org"]),
      url: https(d.content_urls?.desktop?.page, [host]) || "https://" + host + "/wiki/" + slug,
    };
  }
  async function chinese() {
    let hint;
    try {
      if (env.DICT_DB) {
        const row = await statement(env.DICT_DB, "SELECT zh_brief FROM entries_doc WHERE w_lower=?", word.toLowerCase()).first();
        hint = row?.zh_brief.split(/[；;，,（(]/)[0].replace(/[[\]]/g, "").trim();
      } else {
        const doc = await staticDoc(env, word.toLowerCase());
        const zh = doc?.core?.[0]?.gloss || "";
        hint = zh.split(/[；;，,（(]/)[0].replace(/[[\]]/g, "").trim();
      }
    } catch {}
    return summary("zh", hint || word);
  }
  const [en, zh] = await Promise.all([summary("en", word), chinese()]);
  return { en, zh };
}

async function audio(word, get) {
  const data = await get("https://api.dictionaryapi.dev/api/v2/entries/en/" + encodeURIComponent(word));
  const phonetics = [], extraDefs = [], seen = new Set();
  for (const d of list(data)) {
    for (const ph of list(d?.phonetics)) {
      const audio = https(ph?.audio, ["api.dictionaryapi.dev", "upload.wikimedia.org"]);
      if (!audio || seen.has(audio) || phonetics.length >= 8) continue;
      seen.add(audio);
      const region = /-uk\.|british/i.test(audio) ? "uk" : /-us\.|american/i.test(audio) ? "us" : "gen";
      phonetics.push({ text: text(ph.text), audio, region });
    }
    for (const m of list(d?.meanings)) {
      for (const item of list(m?.definitions).slice(0, 2)) {
        if (extraDefs.length < 6 && text(item?.definition)) {
          extraDefs.push({ pos: text(m.partOfSpeech), def: text(item.definition), example: text(item.example) });
        }
      }
    }
  }
  return { phonetics, extraDefs };
}

const providers = new Map(Object.entries({ papers, collocations, wiki, audio }));

async function enrich(word, type, env) {
  const signal = AbortSignal.timeout(8000);
  let successes = 0;
  async function get(base, params = {}, headers = {}) {
    try {
      const url = new URL(base);
      url.search = new URLSearchParams(params).toString();
      const response = await fetch(url.href, {
        signal, redirect: "error", headers: { Accept: "application/json", "User-Agent": AGENT, ...headers },
      });
      if (!response.ok) return null;
      const data = await response.json();
      successes++;
      return data;
    } catch {
      return null;
    }
  }
  const result = await providers.get(type)(word, get, env);
  // Do not pin a complete upstream outage in the cache for a day.
  return json({ type, word, ...result }, 200, successes ? {} : { "Cache-Control": "no-store" });
}

async function api(url, env, ctx) {
  const db = env.DICT_DB;
  const p = url.searchParams;
  const route = url.pathname;
  const key = new URL(url.origin + route);
  // Isolate cached responses across data/format revisions. Ignore any
  // client-supplied cache version, IP or unrelated query parameters.
  key.searchParams.set("v", env.DICT_CACHE_VERSION || "open-core-v2");
  let handle;
  if (route === "/api/dict/stats") {
    handle = async () => {
      if (!db) {
        const stats = await assetJson(env, "stats.json");
        return stats ? json(stats) : json({ error: "unavailable" }, 503);
      }
      const row = await statement(db, "SELECT value FROM meta WHERE key='stats'").first();
      if (!row) return json({ error: "unavailable" }, 503);
      const stats = JSON.parse(row.value);
      delete stats.aliases;
      return json(stats);
    };
  } else if (route === "/api/dict/morphemes") {
    handle = () => (db ? morphemes(db) : staticMorphemes(env));
  } else {
    const param = {
      "/api/dict/entry": "w", "/api/dict/morpheme": "m",
      "/api/dict/suggest": "q", "/api/dict/enrich": "w",
    }[route];
    if (!param) return json({ error: "not_found" }, 404);
    const raw = p.get(param) || "";
    const q = normal(raw);
    if (!q || raw.length > 320 || [...q].length > 160 || /[\u0000-\u001f\u007f]/u.test(raw)) {
      return json({ error: "invalid_query" }, 400);
    }
    key.searchParams.set(param, q);
    if (route === "/api/dict/entry") {
      handle = () => (db ? lookup(db, q) : staticLookup(env, q));
    } else if (route === "/api/dict/enrich") {
      const type = p.get("type");
      if (!providers.has(type) || [...raw].length > 80 || /\p{Nd}{8}/u.test(q) ||
          !/^[\p{L}\p{M}\p{N} .,'()+-]+$/u.test(q) || !/\p{L}/u.test(q) || q.includes("..")) {
        return json({ error: "invalid_enrichment" }, 400);
      }
      key.searchParams.set("type", type);
      handle = () => enrich(q, type, env);
    } else {
      const isSuggest = param === "q";
      const n = isSuggest ? limit(p.get("limit"), 12, 25) : limit(p.get("limit"), 60, 120);
      key.searchParams.set("limit", n);
      handle = isSuggest
        ? async () => json({ query: q, items: await (db ? suggest(db, q, n) : staticSuggest(env, q, n)) })
        : () => (db ? morpheme(db, q.toLowerCase(), n) : staticMorpheme(env, q.toLowerCase(), n));
    }
  }

  const cache = globalThis.caches?.default;
  const req = new Request(key.href);
  if (cache) {
    const hit = await cache.match(req).catch(() => null);
    if (hit) return hit;
  }
  const response = await handle();
  if (cache && response.ok && response.headers.get("Cache-Control") === DAY) {
    const put = cache.put(req, response.clone()).catch(() => {});
    if (ctx?.waitUntil) ctx.waitUntil(put);
    else await put;
  }
  return response;
}

export default {
  async fetch(request, env, ctx) {
    try {
      const url = new URL(request.url);
      const isApi = url.pathname.startsWith("/api/");
      if (isApi) {
        const key = request.headers.get("CF-Connecting-IP") || "unknown";
        const { success } = await env.DICT_LIMIT.limit({ key });
        if (!success) return json({ error: "rate_limited" }, 429, { "Retry-After": "60" });
      }
      if (probe(url.pathname) || BOT.test(request.headers.get("User-Agent") || "")) {
        return json({ error: "forbidden" }, 403);
      }
      if (url.pathname.startsWith("/_data/")) {
        return json({ error: "not_found" }, 404);
      }
      if (!isApi) {
        const asset = await env.ASSETS.fetch(request);
        const response = new Response(asset.body, asset);
        response.headers.set("X-Content-Type-Options", "nosniff");
        return response;
      }
      if (request.method !== "GET") return json({ error: "method_not_allowed" }, 405, { Allow: "GET" });
      return await api(url, env, ctx);
    } catch {
      return json({ error: "unavailable" }, 503);
    }
  },
};
