// Run with Node 22.13+ and no npm dependencies. Exercise the real SQL against
// SQLite behind a mock D1 binding, without accessing Cloudflare or public APIs.
import { after, afterEach, test } from "node:test";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import worker from "../worker.js";

const db = new DatabaseSync(":memory:");
const read = path => readFileSync(new URL(path, import.meta.url), "utf8");
const seed = read("../d1/seed.sql");
db.exec(read("../d1/schema.sql"));
db.exec(seed);

const queries = [];
const limits = [];
const upstream = [];
const realFetch = globalThis.fetch;
const realCaches = globalThis.caches;
const fakeD1 = {
  prepare(sql) {
    queries.push(sql);
    const stmt = db.prepare(sql);
    let params = [];
    return {
      bind(...values) { params = values; return this; },
      async first() { return stmt.get(...params) || null; },
      async all() { return { results: stmt.all(...params), success: true }; },
    };
  },
};
const env = {
  DICT_DB: fakeD1,
  DICT_LIMIT: { async limit({ key }) { limits.push(key); return { success: true }; } },
  ASSETS: { async fetch() { return new Response("local asset"); } },
};
function mockFetch(fn) {
  globalThis.fetch = async (url, init) => {
    const u = new URL(url);
    upstream.push({ u, init });
    return fn(u, init);
  };
}
const offline = () => mockFetch(() => { throw new Error("Unexpected network request"); });
offline();
afterEach(() => {
  upstream.length = queries.length = limits.length = 0;
  globalThis.caches = realCaches;
  offline();
});
after(() => {
  globalThis.fetch = realFetch;
  db.close();
});

function request(path, options = {}, overrides = {}) {
  const headers = { "CF-Connecting-IP": "192.0.2.1", ...options.headers };
  const req = new Request("https://wordfamily.encold.net" + path, { ...options, headers });
  return worker.fetch(req, { ...env, ...overrides });
}

const DAY = "public, max-age=86400, s-maxage=86400";
async function api(path, status = 200, cache = status === 200 ? DAY : "no-store") {
  const res = await request("/api/dict/" + path);
  const data = await res.json();
  assert.equal(res.status, status, JSON.stringify(data).slice(0, 250));
  assert.equal(res.headers.get("Content-Type"), "application/json; charset=utf-8");
  assert.equal(res.headers.get("X-Content-Type-Options"), "nosniff");
  assert.equal(res.headers.get("Cache-Control"), cache);
  return data;
}

test("seed loads twice and has only allowlisted, attributed content", () => {
  assert.ok(Buffer.byteLength(seed) < 500000);
  db.exec(seed);
  const allowed = new Set("OD EN ZH WT MN WN NA NC GO SO WF".split(" "));
  const docs = db.prepare("SELECT payload_json FROM entries_doc").all();
  assert.ok(docs.length > 100);
  assert.doesNotMatch(seed, /[/\\](Users|home)[/\\]|file:\/\/|ECDICT|MorphoLex/i);
  for (const { payload_json } of docs) {
    assert.doesNotMatch(payload_json, /EC|ML/);
    const data = JSON.parse(payload_json, (key, value) => {
      if (key === "src") assert.ok(allowed.has(value));
      return value;
    });
    assert.ok(data.sources.length && data.sources.every(x => allowed.has(x)));
  }
});

test("exporter rejects forbidden sources before serialization and filters mixed inputs", () => {
  execFileSync(process.platform === "win32" ? "python" : "python3", ["-B", "-c", `
import json, sqlite3, export_open_db as wf
db = sqlite3.connect(':memory:')
db.execute("CREATE TABLE observations (w,src)")
db.executemany("INSERT INTO observations VALUES (?,?)",
               [("allowed","EN"), ("restricted","EC"), ("restricted","ML"), ("other","UNKNOWN")])
assert list(wf.rows(db, "observations", "w", sorted(wf.ALLOWED))) == [("allowed","EN")]
for src in ("EC","ML","UNKNOWN"):
    for doc in ({"sources":[src]}, {"sources":["EN"],"examples":[{"src":src}]}):
        try:
            wf.payload(doc)
        except ValueError:
            continue
        raise AssertionError(src)
for word in ("ECG", "XML"):
    doc = {"sources":["EN"], "headword":word}
    assert json.loads(wf.payload(doc)) == doc
try:
    wf.check_text("file:///invalid/example")
except ValueError:
    pass
else:
    raise AssertionError("Path disclosure")
`], { cwd: new URL("../../scripts/", import.meta.url) });
});

test("stats describes this import and links to downloads", async () => {
  const s = await api("stats");
  assert.equal(s.mode, "live");
  assert.equal(s.profile, "open");
  assert.equal(s.tier, "core");
  assert.equal(s.entries, db.prepare("SELECT count(*) AS n FROM entries_doc").get().n);
  assert.equal(s.morphemes, 122);
  for (const k of ["chinese", "segmented", "family"]) assert.ok(s[k] > 0 && s[k] <= s.entries);
  assert.match(s.updatedAt, /^\d{4}-\d\d-\d\d$/);
  for (const k of ["releasesUrl", "mdx", "yomitan", "stardict", "macosGuide"]) {
    assert.match(s.downloads[k], /^https:\/\/github.com\/Ecold07\/WordFamily-Dictionary/);
  }
});

test("exact lookup takes a single row and expands a connected derivation graph", async () => {
  const e = await api("entry?w=unpredictability");
  assert.equal(queries.length, 1);
  assert.deepEqual(Object.keys(e).sort(), "headword matchedFrom ipa core details extraZh enDefs examples lemma forms morphemes family relations collocations etymology notes sources".split(" ").sort());
  assert.deepEqual(Object.keys(e.ipa).sort(), ["gen", "uk", "us"]);
  assert.equal(e.matchedFrom, null);
  assert.deepEqual(e.core[0], { pos: "n.", gloss: "不可预测性", src: "WF" });
  assert.deepEqual(e.morphemes.map(m => m.part), ["un-", "predict", "-able", "-ity"]);
  assert.ok(e.morphemes.every(m => m.clickable));
  assert.deepEqual(e.family.path, ["predict", "predictable", "unpredictable", "unpredictability"]);
  assert.ok(e.family.parents.some(p => p.w === "unpredictable"));
  assert.ok(e.family.peers.includes("predictor"));
  const { nodes, edges } = e.family.graph;
  const ids = new Set(nodes.map(n => n.id));
  assert.equal(ids.size, nodes.length);
  assert.ok(nodes.every(n => n.label === n.id && typeof n.gloss === "string"));
  assert.equal(nodes.filter(n => n.role === "current").length, 1);
  assert.ok(edges.every(v => ids.has(v.source) && ids.has(v.target) && v.source !== v.target));
  assert.ok(e.details.length && e.examples.length);
});

test("case, phrases, exact inflected words and alias-only redirects", async () => {
  assert.equal((await api("entry?w=PrEdICt")).headword, "predict");
  assert.equal((await api("entry?w=gene%20expression")).core[0].gloss, "基因表达");
  const direct = await api("entry?w=studies");
  assert.equal(direct.headword, "studies");
  assert.equal(direct.matchedFrom, null);
  assert.equal(direct.lemma[0].w, "study");
  const alias = await api("entry?w=PreDicTors");
  assert.equal(alias.headword, "predictor");
  assert.equal(alias.matchedFrom, "PreDicTors");
  assert.equal((await api("entry?w=predictor")).matchedFrom, null);
});

test("English-only entries have a primary gloss and non-duplicated definitions", async () => {
  const e = await api("entry?w=glycemia");
  assert.ok(e.core[0].gloss && e.sources.includes(e.core[0].src));
  assert.ok(e.enDefs.every(v => v.code || v.gloss !== e.core[0].gloss));
});

test("missing entries offer prefix suggestions and handle literal wildcard characters", async () => {
  const missing = await api("entry?w=unpred", 404);
  assert.equal(missing.error, "not_found");
  assert.equal(missing.query, "unpred");
  assert.ok(missing.suggestions.includes("unpredictable"));
  assert.deepEqual((await api("entry?w=%25%27_", 404)).suggestions, []);
});

test("suggest supports prefixes, inflected forms, affixes and Chinese substrings", async () => {
  const first = (await api("suggest?q=pred&limit=1")).items[0];
  assert.equal(first.w, "predict");
  assert.equal(first.zh, "预测；预言");
  const prefix = await api("suggest?q=Unpred");
  assert.ok(prefix.items.every(i => i.w.startsWith("unpred")));
  assert.ok(prefix.items.some(i => i.w === "unpredictability" && i.hasFamily && i.hasSeg));
  for (const s of ["bio-", "-able"]) {
    const m = (await api("suggest?q=" + s)).items[0];
    assert.equal(m.kind, "morpheme");
    assert.equal(m.target, s);
  }
  const alias = (await api("suggest?q=studies")).items.find(i => i.kind === "alias");
  assert.equal(alias.target, "study");
  assert.equal(alias.w, "studies");
  const zh = await api("suggest?q=磷酸化");
  assert.ok(zh.items.some(i => i.w === "phosphorylation"));
  assert.ok(zh.items.some(i => i.w === "dephosphorylation"));
  assert.ok(zh.items.every(i => i.zh.includes("磷酸化")));
  assert.deepEqual((await api("suggest?q=龘")).items, []);
});

test("both limit ranges are enforced for defaults, invalid and excessive values", async () => {
  db.exec("SAVEPOINT extra");
  try {
    for (let i = 0; i < 130; i++) {
      const w = "test" + i;
      db.prepare("INSERT INTO suggest_idx(w_lower,headword) VALUES(?,?)").run(w, w);
      db.prepare("INSERT INTO morpheme_members(part,w_lower,headword) VALUES('bio-',?,?)").run(w, w);
    }
    for (const [value, count, members] of [["999", 25, 120], ["-1", 1, 1], ["0", 1, 1], ["", 12, 60], ["bad", 12, 60]]) {
      assert.equal((await api("suggest?q=test&limit=" + value)).items.length, count);
      assert.equal((await api("morpheme?m=bio-&limit=" + value)).members.length, members);
    }
  } finally {
    db.exec("ROLLBACK TO extra; RELEASE extra");
  }
});

test("an inflected acronym does not displace a higher-ranked word prefix", async () => {
  db.exec("SAVEPOINT acronym");
  try {
    db.exec("INSERT INTO suggest_idx(w_lower,headword,score) VALUES('pr','PR',80000)");
    db.exec("INSERT INTO aliases_idx VALUES('pred','pr','PR','过去式')");
    const { items } = await api("suggest?q=pred&limit=2");
    assert.deepEqual(items.map(item => item.target), ["predict", "PR"]);
    assert.equal(items[1].kind, "alias");
  } finally {
    db.exec("ROLLBACK TO acronym; RELEASE acronym");
  }
});

test("curated morphemes expose only live members", async () => {
  const parts = await api("morphemes");
  assert.equal(parts.items.length, 122);
  const bio = parts.items.find(m => m.part === "bio-");
  assert.ok(bio.examples.includes("bioinformatics"));
  const m = await api("morpheme?m=BIO-");
  assert.equal(m.kind, "组合形式");
  assert.equal(m.gloss, "生命；生物");
  assert.equal(m.members.length, bio.count);
  assert.ok(m.members.some(x => x.w === "bioinformatics" && typeof x.hasFamily === "boolean"));
  await api("morpheme?m=nothing-", 404);
});

test("bad parameters are rejected before any upstream call", async () => {
  for (const w of ["", " ", "x@example.org", "x" + "y".repeat(80), "term12345678", "x/../y", "a%00b"]) {
    await api("enrich?w=" + w + "&type=papers", 400);
  }
  for (const path of ["entry", "suggest?q=", "morpheme?m=", "enrich?w=a", "enrich?w=a&type=bad", "enrich?w=a&type=toString"]) {
    await api(path, 400);
  }
  assert.equal(upstream.length, 0);
  assert.equal(queries.length, 0);
});

test("papers merges the two sources, normalizes DOI and keeps a relevant snippet", async () => {
  mockFetch(url => url.host === "www.ebi.ac.uk" ?
    Response.json({ resultList: { result: [{
      title: "Paper A", doi: "10.1038/X", journalInfo: { journal: { title: "Nature" } },
      abstractText: "a".repeat(300) + "<b>phosphorylation</b> observed", pubYear: "2025", citedByCount: 0,
    }] } }) :
    Response.json({ results: [
      { title: "Duplicate A", doi: "https://doi.org/10.1038/x" },
      { title: "Paper B", doi: "https://doi.org/10.1234/b", publication_year: 2026,
        cited_by_count: 33, primary_location: { source: { display_name: "Science" } } },
    ] }));
  const data = await api("enrich?w=phosphorylation&type=papers");
  assert.equal(data.type, "papers");
  assert.equal(data.word, "phosphorylation");
  assert.deepEqual(data.items.map(i => i.source), ["Europe PMC", "OpenAlex"]);
  const [a, b] = data.items;
  assert.match(a.snippet, /phosphorylation/);
  assert.doesNotMatch(a.snippet, /<b>/);
  assert.equal(a.journal, "Nature");
  assert.equal(a.citations, 0);
  assert.equal(a.year, 2025);
  assert.equal(b.url, "https://doi.org/10.1234/b");
  assert.equal(b.journal, "Science");
  assert.ok(upstream.every(({ init }) => init.headers["User-Agent"].includes("WordFamily/") && init.signal instanceof AbortSignal));
});

test("papers strips dirty HTML tags, filters attribute-only false hits, and snaps snippets to word boundaries", async () => {
  mockFetch(url => url.host === "www.ebi.ac.uk" ?
    Response.json({ resultList: { result: [
      {
        title: '<span class="word"><span class="changedDisabled">Ferrous <span class="word">Ion Seed Priming',
        abstractText: '<span class="word">Rice root imaging &amp; DNA <span class="word">analysis</span>',
        doi: "10.1000/dirty",
      },
      {
        title: "<i>In vitro</i> H<sub>2</sub>O &amp; children&#39;s word learning",
        abstractText: "Long intro sentence designed carefully to push the start offset past the middle of a term boundary watch fifth and sixth graders were administered measures of word reading, arithmetic fluency, and mathematical problems across elementary school classrooms today.",
        doi: "10.1000/clean",
      },
    ] } }) :
    Response.json({ results: [] }));
  const data = await api("enrich?w=word&type=papers");
  assert.equal(data.items.length, 1);
  const item = data.items[0];
  assert.equal(item.title, "In vitro H2O & children's word learning");
  assert.doesNotMatch(item.title, /<|&amp;|&#39;/);
  assert.doesNotMatch(item.snippet, /^…(?:tch|ch|h)\s/);
  assert.match(item.snippet, /^…[a-zA-Z]+ /);
  assert.match(item.snippet, /word reading/);
});

test("an upstream HTTP error preserves the other provider's response", async () => {
  mockFetch(url => url.host === "api.openalex.org" ? Response.json({ results: [{ title: "Only result" }] })
    : new Response(null, { status: 503 }));
  assert.equal((await api("enrich?w=gene%20expression&type=papers")).items[0].source, "OpenAlex");
});

test("Datamuse groups are independent even with malformed JSON", async () => {
  mockFetch(url => {
    const key = [...url.searchParams.keys()][0];
    return key === "rel_trg" ? new Response("no json") : Response.json([{ word: key }]);
  });
  assert.deepEqual(await api("enrich?w=prediction&type=collocations"), {
    type: "collocations", word: "prediction", modifiers: ["rel_jjb"], nouns: ["rel_jja"], triggers: [], related: ["ml"],
  });
});

test("wiki uses the Chinese hint, restricts external links and skips disambiguation", async () => {
  mockFetch(url => url.host === "en.wikipedia.org"
    ? Response.json({ title: "Glycolysis", extract: "English", thumbnail: { source: "javascript:x" },
        content_urls: { desktop: { page: "https://example.org/surprise" } } })
    : Response.json({ title: "糖酵解", extract: "中文" }));
  const data = await api("enrich?w=glycolysis&type=wiki");
  assert.equal(data.en.thumbnail, null);
  assert.equal(new URL(data.en.url).host, "en.wikipedia.org");
  assert.equal(data.zh.title, "糖酵解");
  assert.ok(upstream.some(({ u }) => decodeURIComponent(u.pathname).endsWith("/糖酵解")));
  assert.ok(upstream.every(({ init }) => init.headers["User-Agent"].includes("https://wordfamily.encold.net/")));
  mockFetch(() => Response.json({ type: "disambiguation", extract: "not an article" }));
  assert.equal((await api("enrich?w=term&type=wiki")).en, null);
});

test("audio retains safe, unique recordings, regional labels and definitions", async () => {
  const url = "https://api.dictionaryapi.dev/media/pronunciations/en/predict-us.mp3";
  mockFetch(() => Response.json([{
    phonetics: [{ audio: url, text: "/p/" }, { audio: url }, { audio: "http://bad" }, { audio: "javascript:x" }],
    meanings: [{ partOfSpeech: "verb", definitions: [{ definition: "to forecast", example: "I predict rain" }] }],
  }]));
  assert.deepEqual(await api("enrich?w=predict&type=audio"), {
    type: "audio", word: "predict", phonetics: [{ audio: url, text: "/p/", region: "us" }],
    extraDefs: [{ pos: "verb", def: "to forecast", example: "I predict rain" }],
  });
});

test("eight-second budget aborts an entire request without caching an outage", async t => {
  const calls = [];
  t.mock.method(AbortSignal, "timeout", ms => {
    calls.push(ms);
    return AbortSignal.abort(new DOMException("timeout", "TimeoutError"));
  });
  mockFetch((_, init) => init.signal.throwIfAborted());
  for (const [type, fields] of Object.entries({
    wiki: { en: null, zh: null }, papers: { items: [] }, audio: { phonetics: [], extraDefs: [] },
    collocations: { modifiers: [], nouns: [], triggers: [], related: [] },
  })) {
    assert.deepEqual(await api("enrich?w=test&type=" + type, 200, "no-store"), { type, word: "test", ...fields });
  }
  assert.deepEqual(calls, [8000, 8000, 8000, 8000]);
  assert.equal(upstream.length, 9);
  assert.ok(upstream.every(({ init }) => init.signal.aborted));
});

test("IP limits run before cache hits, invalid routes and upstream fetches", async () => {
  const cache = new Map();
  globalThis.caches = { default: {
    async match(req) { return cache.get(req.url)?.clone(); },
    async put(req, res) { cache.set(req.url, res); },
  } };
  mockFetch(() => Response.json([]));
  await api("enrich?w=predict&type=audio&unused=1&v=attacker");
  await api("enrich?type=audio&w=predict");
  assert.equal(upstream.length, 1);
  await api("stats");
  await api("stats");
  await api("entry?w=never-ever-xyz", 404);
  await api("other", 404);
  assert.equal(cache.size, 2);
  assert.ok(queries.filter(q => q.includes("key='stats'")).length === 1);
  assert.deepEqual(limits, Array(6).fill("192.0.2.1"));
  const res = await request("/api/dict/stats", {}, { DICT_LIMIT: { async limit() { return { success: false }; } } });
  assert.equal(res.status, 429);
  assert.equal(res.headers.get("Retry-After"), "60");
  const updated = await request("/api/dict/stats", {}, { DICT_CACHE_VERSION: "next" });
  assert.equal(updated.status, 200);
  assert.equal(cache.size, 3);
  assert.equal(queries.filter(q => q.includes("key='stats'")).length, 2);
});

test("forbidden scrapers and encoded probe paths cannot reach storage", async () => {
  for (const path of ["/.env", "/.git/config", "/api/dict/%2Eenv", "/api/..%2Fprivate", "/%252egit/HEAD"]) {
    assert.equal((await request(path)).status, 403);
  }
  for (const ua of ["Scrapy/2.0", "sqlmap", "python-requests/2", "AhrefsBot"]) {
    assert.equal((await request("/api/dict/stats", { headers: { "User-Agent": ua } })).status, 403);
  }
  assert.equal(queries.length, 0);
  assert.equal(upstream.length, 0);
});

test("static assets work and storage failures do not leak implementation details", async () => {
  const asset = await request("/");
  assert.equal(await asset.text(), "local asset");
  assert.equal(asset.headers.get("X-Content-Type-Options"), "nosniff");
  const badMethod = await request("/api/dict/stats", { method: "POST" });
  assert.equal(badMethod.status, 405);
  assert.equal(badMethod.headers.get("Allow"), "GET");
  const error = await request("/api/dict/stats", {}, { DICT_DB: null });
  assert.equal(error.status, 503);
  assert.deepEqual(await error.json(), { error: "unavailable" });
});

test("static shard backend serves all 6 routes without D1 and blocks /_data/*", async t => {
  const tmpDir = mkdtempSync(join(tmpdir(), "wf-shards-test-"));
  t.after(() => rmSync(tmpDir, { recursive: true, force: true }));
  const sqlitePath = join(tmpDir, "seed.sqlite");
  const shardDir = join(tmpDir, "shards");
  const seedDb = new DatabaseSync(sqlitePath);
  seedDb.exec(read("../d1/schema.sql"));
  seedDb.exec(seed);
  seedDb.close();

  execFileSync(
    process.platform === "win32" ? "python" : "python3",
    ["-B", "export_static_shards.py", "--input", sqlitePath, "--out", shardDir],
    { cwd: new URL("../../scripts/", import.meta.url) },
  );

  const staticAssets = {
    async fetch(req) {
      const p = new URL(req.url).pathname;
      if (p.startsWith("/_data/")) {
        const fp = join(shardDir, p.slice("/_data/".length));
        if (!fp.startsWith(shardDir) || !existsSync(fp)) return new Response("not found", { status: 404 });
        return new Response(readFileSync(fp), { headers: { "Content-Type": "application/json" } });
      }
      return new Response("static ui");
    },
  };
  const staticEnv = {
    DICT_LIMIT: { async limit() { return { success: true }; } },
    ASSETS: staticAssets,
  };
  async function sreq(path, expectedStatus = 200) {
    const req = new Request("https://wordfamily.encold.net" + path, {
      headers: { "CF-Connecting-IP": "192.0.2.2" },
    });
    const res = await worker.fetch(req, staticEnv);
    const data = await res.json();
    assert.equal(res.status, expectedStatus, `${path}: ${JSON.stringify(data).slice(0, 200)}`);
    return data;
  }

  // Block direct access to internal shard files
  assert.equal((await worker.fetch(new Request("https://wordfamily.encold.net/_data/stats.json"), staticEnv)).status, 404);

  // Stats
  const stats = await sreq("/api/dict/stats");
  assert.equal(stats.mode, "live");
  assert.equal(stats.profile, "open");
  assert.equal(stats.tier, "core");
  assert.equal(stats.entries, db.prepare("SELECT count(*) AS n FROM entries_doc").get().n);
  assert.equal(stats.morphemes, 122);

  // Entry lookups (exact, case, phrase, alias, English-only, 404 suggestions)
  const unpred = await sreq("/api/dict/entry?w=unpredictability");
  assert.deepEqual(unpred.core[0], { pos: "n.", gloss: "不可预测性", src: "WF" });
  assert.deepEqual(unpred.morphemes.map(m => m.part), ["un-", "predict", "-able", "-ity"]);
  assert.ok(unpred.family.peers.includes("predictor"));
  assert.equal((await sreq("/api/dict/entry?w=PrEdICt")).headword, "predict");
  assert.equal((await sreq("/api/dict/entry?w=gene%20expression")).core[0].gloss, "基因表达");
  const alias = await sreq("/api/dict/entry?w=PreDicTors");
  assert.equal(alias.headword, "predictor");
  assert.equal(alias.matchedFrom, "PreDicTors");
  const glyc = await sreq("/api/dict/entry?w=glycemia");
  assert.ok(glyc.core[0].gloss && glyc.sources.includes(glyc.core[0].src));
  const missing = await sreq("/api/dict/entry?w=unpred", 404);
  assert.ok(missing.suggestions.includes("unpredictable"));

  // Suggest (1-char, 2-char, 3+-char, affix, alias, Chinese, missing, limit clamp)
  assert.ok((await sreq("/api/dict/suggest?q=p")).items.length > 0);
  assert.ok((await sreq("/api/dict/suggest?q=pr")).items.some(i => i.w.toLowerCase().startsWith("pr")));
  const pref = await sreq("/api/dict/suggest?q=Unpred");
  assert.ok(pref.items.every(i => i.w.toLowerCase().startsWith("unpred")));
  assert.ok(pref.items.some(i => i.w === "unpredictability" && i.hasFamily && i.hasSeg));
  for (const s of ["bio-", "-able"]) {
    const m = (await sreq("/api/dict/suggest?q=" + s)).items[0];
    assert.equal(m.kind, "morpheme");
    assert.equal(m.target, s);
  }
  const sAlias = (await sreq("/api/dict/suggest?q=studies")).items.find(i => i.kind === "alias");
  assert.equal(sAlias.target, "study");
  const zh = await sreq("/api/dict/suggest?q=%E7%A3%B7%E9%85%B8%E5%8C%96");
  assert.ok(zh.items.some(i => i.w === "phosphorylation"));
  assert.ok(zh.items.some(i => i.w === "dephosphorylation"));
  assert.deepEqual((await sreq("/api/dict/suggest?q=%E9%BE%98")).items, []);
  assert.ok((await sreq("/api/dict/suggest?q=p&limit=999")).items.length <= 25);

  // Morphemes & single morpheme
  const parts = await sreq("/api/dict/morphemes");
  assert.equal(parts.items.length, 122);
  const bio = await sreq("/api/dict/morpheme?m=BIO-");
  assert.equal(bio.gloss, "生命；生物");
  assert.ok(bio.members.some(x => x.w === "bioinformatics"));
  await sreq("/api/dict/morpheme?m=nothing-", 404);

  // Wiki enrichment Chinese hint works without D1
  mockFetch(url => url.host === "en.wikipedia.org"
    ? Response.json({ title: "Glycolysis", extract: "English" })
    : Response.json({ title: "糖酵解", extract: "中文" }));
  const wikiData = await sreq("/api/dict/enrich?w=glycolysis&type=wiki");
  assert.equal(wikiData.zh.title, "糖酵解");
  assert.ok(upstream.some(({ u }) => decodeURIComponent(u.pathname).endsWith("/糖酵解")));
});
