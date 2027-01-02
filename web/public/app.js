/* WordFamily Web App (wordfamily.encold.net)
 * Supports the Cloudflare Worker API (/api/dict/*) with seamless fallback to pure-open demo-data.js.
 */
(() => {
  "use strict";

  const SOURCE_NAMES = {
    OD: "Open Dictionary 2.0",
    EN: "Wiktionary EN",
    ZH: "维基词典 ZH",
    WT: "Wiktionary 译名",
    NA: "教研院生命科学",
    NC: "NCI Thesaurus",
    GO: "Gene Ontology",
    SO: "Sequence Ontology",
    WN: "Open English Wordnet",
    MN: "MorphyNet",
    WF: "WordFamily 编校",
  };

  const READER_SAMPLES = {
    bio: "Hyperphosphorylation of specific transcription factors regulates gene expression during the cell cycle. Inhibition of polymerase activity reduces transcriptional output, while hydrophobic interactions stabilize protein complexes undergoing endocytosis or exocytosis. Modern bioinformatics and epigenetics studies rely on reproducible quantitative prediction models.",
    ml: "The unpredictability of complex biological networks makes accurate prediction challenging. A predictive model must convert raw biochemical measurements into interpretable features without overfitting. When training data are irreplaceable and studies remain incomplete, misunderstanding model responsibility can lead to unstable conclusions.",
  };

  const state = {
    mode: "demo",
    stats: null,
    currentWord: null,
    currentEntry: null,
    currentEnrichTab: "papers",
    enrichCache: new Map(),
    audioMap: {}, // { uk: url, us: url }
    slowSpeech: false,
    cy: null,
    tree: null,
    graphLayout: "tree",
    view: "lookup",
    lookupId: 0,
    suggestId: 0,
    suggestIndex: -1,
    suggestItems: [],
    suggestTimer: null,
    activeMorphemeCat: "all",
    activeMorpheme: null,
    morphemes: [],
    wordbook: loadJSON("wf.wordbook.v1", {}),
    history: loadJSON("wf.history.v1", []),
    wbFilter: "all",
    flashQueue: [],
    flashIdx: 0,
    flashFlipped: false,
    readerTokens: [],
  };

  const $ = (sel, root = document) => root.querySelector(sel);
  const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
  const esc = (s) =>
    String(s ?? "")
      .replaceAll("&", "&amp;")
      .replaceAll("<", "&lt;")
      .replaceAll(">", "&gt;")
      .replaceAll('"', "&quot;")
      .replaceAll("'", "&#39;");
  const safeHttps = (u) => {
    try {
      const p = new URL(String(u));
      return p.protocol === "https:" ? p.href : "";
    } catch {
      return "";
    }
  };
  const isDark = () => {
    const t = document.documentElement.getAttribute("data-theme");
    if (t === "dark") return true;
    if (t === "light") return false;
    return matchMedia("(prefers-color-scheme: dark)").matches;
  };
  const cssVar = (name) =>
    getComputedStyle(document.documentElement).getPropertyValue(name).trim();

  function loadJSON(key, fallback) {
    try {
      const raw = localStorage.getItem(key);
      return raw ? JSON.parse(raw) : fallback;
    } catch {
      return fallback;
    }
  }
  function saveJSON(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch {}
  }

  let toastTimer;
  function toast(msg) {
    const el = $("#toast");
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => (el.hidden = true), 2300);
  }

  function refreshIcons() {
    if (window.lucide?.createIcons) window.lucide.createIcons();
  }

  /* ==================== THEME ==================== */
  function applyTheme(theme) {
    if (theme === "light" || theme === "dark") {
      document.documentElement.setAttribute("data-theme", theme);
      saveJSON("wf.theme", theme);
    } else {
      document.documentElement.removeAttribute("data-theme");
    }
    const icon = $("#themeIcon");
    if (icon) icon.setAttribute("data-lucide", isDark() ? "sun" : "moon");
    refreshIcons();
    if (state.cy) styleCytoscape();
  }

  /* ==================== DATA LAYER (LIVE API / DEMO) ==================== */
  async function fetchWithTimeout(url, ms = 8000) {
    const ctrl = new AbortController();
    const id = setTimeout(() => ctrl.abort(), ms);
    try {
      const res = await fetch(url, { signal: ctrl.signal });
      if (!res.ok) throw new Error("HTTP " + res.status);
      return res;
    } finally {
      clearTimeout(id);
    }
  }

  async function initDataLayer() {
    const savedTheme = loadJSON("wf.theme", null);
    applyTheme(savedTheme);

    try {
      const res = await fetchWithTimeout("/api/dict/stats", 1800);
      const ct = res.headers.get("content-type") || "";
      if (ct.includes("application/json")) {
        const data = await res.json();
        if (data?.mode === "live") {
          state.mode = "live";
          state.stats = data;
          updateDownloadLinks(data.downloads);
          $("#statusRibbon").hidden = true;
          try {
            const mr = await fetchWithTimeout("/api/dict/morphemes", 4000);
            const md = await mr.json();
            state.morphemes = md.items || [];
          } catch {
            // A transient failure must not present demo counts as live statistics.
            state.morphemes = [];
          }
          return;
        }
      }
    } catch {}

    // Fallback: pure-open demo-data.js
    const demo = window.WF_DEMO;
    state.mode = "demo";
    state.stats = demo?.stats || { entries: 0, morphemes: 0 };
    state.morphemes = demo?.morphemes || [];
    updateDownloadLinks(state.stats.downloads);
    $("#statusText").textContent =
      `离线演示词库 · ${state.stats.entries} 个词条 · ${state.stats.morphemes} 个语素`;
    $("#statusRibbon").hidden = false;
  }

  function updateDownloadLinks(dl) {
    if (!dl) return;
    if (safeHttps(dl.mdx)) $("#dlMdx").href = safeHttps(dl.mdx);
    if (safeHttps(dl.yomitan)) $("#dlYomitan").href = safeHttps(dl.yomitan);
    if (safeHttps(dl.stardict)) $("#dlStardict").href = safeHttps(dl.stardict);
    if (safeHttps(dl.macosGuide)) $("#dlMacos").href = safeHttps(dl.macosGuide);
  }

  function demoSuggest(q, limit = 12) {
    const demo = window.WF_DEMO;
    if (!demo) return [];
    const ql = q.trim().toLowerCase();
    if (!ql) return [];
    const isZh = /[\u3400-\u9fff]/.test(ql);
    const items = [];
    const seen = new Set();

    if (!isZh && demo.aliases && Object.hasOwn(demo.aliases, ql)) {
      const target = demo.aliases[ql];
      const e = demo.entries[target];
      if (e) {
        items.push({
          w: ql,
          zh: (e.core?.[0]?.gloss || "").slice(0, 32),
          pos: e.core?.[0]?.pos || "",
          kind: "alias",
          target: e.headword,
          hasFamily: (e.family?.graph?.nodes?.length || 0) > 1,
          hasSeg: (e.morphemes?.length || 0) > 0,
        });
        seen.add(e.headword.toLowerCase());
      }
    }

    const candidates = Object.values(demo.entries).map((e) => {
      const wl = e.headword.toLowerCase();
      const zh = (e.core || []).map((c) => c.gloss).join("；");
      let score = 0;
      if (isZh) {
        if (zh.includes(ql)) score = zh.startsWith(ql) ? 100 : 60;
      } else {
        if (wl === ql) score = 200;
        else if (wl.startsWith(ql)) score = 120 - Math.min(40, wl.length);
        else if (wl.includes(ql)) score = 50 - Math.min(30, wl.length);
      }
      return { e, score, zh };
    });

    candidates
      .filter((x) => x.score > 0 && !seen.has(x.e.headword.toLowerCase()))
      .sort((a, b) => b.score - a.score)
      .slice(0, limit)
      .forEach(({ e, zh }) => {
        seen.add(e.headword.toLowerCase());
        items.push({
          w: e.headword,
          zh: zh.slice(0, 38),
          pos: e.core?.[0]?.pos || "",
          kind: e.headword.startsWith("-") || e.headword.endsWith("-") ? "morpheme" : "word",
          target: e.headword,
          hasFamily: (e.family?.graph?.nodes?.length || 0) > 1,
          hasSeg: (e.morphemes?.length || 0) > 0,
        });
      });

    if (items.length < limit) {
      for (const m of state.morphemes) {
        const ml = m.part.toLowerCase();
        if (
          (isZh ? m.gloss.includes(ql) : ml.startsWith(ql) || ml.includes(ql)) &&
          !seen.has(ml)
        ) {
          seen.add(ml);
          items.push({
            w: m.part,
            zh: m.gloss,
            pos: m.kind,
            kind: "morpheme",
            target: m.part,
            hasFamily: false,
            hasSeg: false,
          });
          if (items.length >= limit) break;
        }
      }
    }
    return items.slice(0, limit);
  }

  async function apiSuggest(q) {
    await state.ready;
    if (!q.trim()) return [];
    if (state.mode === "live") {
      try {
        const r = await fetchWithTimeout(
          `/api/dict/suggest?q=${encodeURIComponent(q)}&limit=12`,
          3000,
        );
        const d = await r.json();
        return d.items || [];
      } catch {
        return [];
      }
    }
    return demoSuggest(q, 12);
  }

  async function apiEntry(word) {
    const clean = word.trim();
    if (!clean) return { ok: false, suggestions: [] };
    if (state.mode === "live") {
      try {
        const res = await fetch(`/api/dict/entry?w=${encodeURIComponent(clean)}`, { signal: AbortSignal.timeout(8000) });
        const data = await res.json();
        if (res.ok) return { ok: true, entry: data };
        return { ok: false, status: res.status, suggestions: data.suggestions || [] };
      } catch {
        return { ok: false, status: 503, suggestions: [] };
      }
    }
    const demo = window.WF_DEMO;
    const wl = clean.toLowerCase();
    if (demo?.entries && Object.hasOwn(demo.entries, wl)) return { ok: true, entry: demo.entries[wl] };
    if (demo?.aliases && Object.hasOwn(demo.aliases, wl) && demo.entries[demo.aliases[wl]]) {
      const e = structuredClone(demo.entries[demo.aliases[wl]]);
      e.matchedFrom = clean;
      return { ok: true, entry: e };
    }
    // Fallback for curated morpheme cards not in demo.entries
    const m = state.morphemes.find((x) => x.part.toLowerCase() === wl);
    if (m) {
      return {
        ok: true,
        entry: {
          headword: m.part,
          matchedFrom: null,
          ipa: { uk: "", us: "", gen: "" },
          core: [{ pos: m.kind, gloss: m.gloss, src: "WF" }],
          details: [],
          extraZh: [],
          enDefs: [],
          examples: [],
          lemma: [],
          forms: [],
          morphemes: [],
          family: {
            parents: [],
            path: [],
            children: (m.members || []).map((x) => ({ w: x.w, gloss: x.zh })),
            peers: [],
            graph: {
              nodes: [
                { id: m.part, label: m.part, role: "current", gloss: m.gloss },
                ...(m.members || []).slice(0, 12).map((x) => ({
                  id: x.w,
                  label: x.w,
                  role: "child",
                  gloss: x.zh,
                })),
              ],
              edges: (m.members || []).slice(0, 12).map((x) => ({
                source: m.part,
                target: x.w,
                affix: m.kind,
              })),
            },
          },
          relations: { synonym: [], antonym: [], hypernym: [], alternative_form: [] },
          collocations: [],
          etymology: null,
          notes: [],
          sources: ["WF"],
        },
      };
    }
    return {
      ok: false,
      suggestions: demoSuggest(clean, 8).map((x) => x.w),
    };
  }

  /* ==================== FREE EXTERNAL ENRICHMENT ==================== */
  async function loadEnrichment(word, type, entry) {
    const key = `${type}:${word.toLowerCase()}`;
    if (state.enrichCache.has(key)) return state.enrichCache.get(key);

    if (state.mode === "live") {
      try {
        const r = await fetchWithTimeout(
          `/api/dict/enrich?w=${encodeURIComponent(word)}&type=${encodeURIComponent(type)}`,
          8500,
        );
        const d = await r.json();
        state.enrichCache.set(key, d);
        return d;
      } catch {}
    }

    let result = null;
    if (type === "papers") result = await enrichPapersClient(word);
    else if (type === "collocations") result = await enrichCollocationsClient(word);
    else if (type === "wiki") {
      const zhHint = entry?.core?.[0]?.gloss?.split(/[；;，,]/)[0]?.replace(/[^\u3400-\u9fffA-Za-z0-9\s-]/g, "").trim() || "";
      result = await enrichWikiClient(word, zhHint);
    } else if (type === "audio") result = await enrichAudioClient(word);

    if (result) state.enrichCache.set(key, result);
    return result;
  }

  function cleanHtml(raw) {
    const s = String(raw || "")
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
    return s
      .replace(/<\/?(?:p|div|br|li|tr|td|th|h[1-6])\b[^>]*>/gi, " ")
      .replace(/<\/?[a-zA-Z!][a-zA-Z0-9:-]*(?:\s[^>]*)?\/?>/g, "")
      .replace(/<[a-zA-Z][a-zA-Z0-9:-]*(?:\s[^>]*)?$/g, "")
      .replace(/\s+/g, " ")
      .trim();
  }

  async function enrichPapersClient(word) {
    const items = [];
    const wl = word.toLowerCase();
    try {
      const u = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(`"${word}"`)}&resultType=core&pageSize=4&format=json`;
      const r = await fetchWithTimeout(u, 7500);
      const d = await r.json();
      for (const p of d?.resultList?.result || []) {
        const rawTitle = String(p.title || "");
        const rawAbs = String(p.abstractText || "");
        const title = cleanHtml(rawTitle);
        if (!title) continue;
        const abs = cleanHtml(rawAbs);
        if (/<[^>]+>|&lt;\/?[a-zA-Z]/i.test(rawTitle + rawAbs)) {
          const rawCombined = (rawTitle + " " + rawAbs).toLowerCase();
          const cleanCombined = (title + " " + abs).toLowerCase();
          if (rawCombined.includes(wl) && !cleanCombined.includes(wl)) continue;
        }
        const snippet = extractSnippet(abs, word);
        const doi = p.doi || "";
        items.push({
          title,
          snippet,
          journal: cleanHtml(p.journalTitle || p.journalInfo?.journal?.title || ""),
          year: p.pubYear || "",
          citations: p.citedByCount ?? null,
          doi,
          url: doi ? `https://doi.org/${doi}` : p.pmcid ? `https://europepmc.org/article/PMC/${p.pmcid}` : "",
          source: "Europe PMC",
        });
      }
    } catch {}

    if (items.length < 2) {
      try {
        const u = `https://api.openalex.org/works?search=${encodeURIComponent(word)}&per-page=4&select=title,doi,publication_year,cited_by_count,primary_location`;
        const r = await fetchWithTimeout(u, 7500);
        const d = await r.json();
        for (const p of d?.results || []) {
          const title = cleanHtml(p.title || "");
          if (!title) continue;
          const doi = (p.doi || "").replace(/^https:\/\/doi\.org\//i, "");
          if (doi && items.some((x) => x.doi === doi)) continue;
          items.push({
            title,
            snippet: "",
            journal: cleanHtml(p.primary_location?.source?.display_name || ""),
            year: p.publication_year || "",
            citations: p.cited_by_count ?? null,
            doi,
            url: doi ? `https://doi.org/${doi}` : "",
            source: "OpenAlex",
          });
        }
      } catch {}
    }
    return { type: "papers", word, items: items.slice(0, 5) };
  }

  function extractSnippet(text, word) {
    const s = cleanHtml(text);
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

  async function enrichCollocationsClient(word) {
    const q = encodeURIComponent(word);
    const pull = async (param) => {
      try {
        const r = await fetchWithTimeout(`https://api.datamuse.com/words?${param}=${q}&max=10`, 6000);
        const d = await r.json();
        return (d || []).map((x) => x.word).filter(Boolean);
      } catch {
        return [];
      }
    };
    const [modifiers, nouns, triggers, related] = await Promise.all([
      pull("rel_jjb"),
      pull("rel_jja"),
      pull("rel_trg"),
      pull("ml"),
    ]);
    return { type: "collocations", word, modifiers, nouns, triggers, related: related.slice(0, 10) };
  }

  async function enrichWikiClient(word, zhHint) {
    const fetchSum = async (lang, title) => {
      if (!title) return null;
      try {
        const r = await fetchWithTimeout(
          `https://${lang}.wikipedia.org/api/rest_v1/page/summary/${encodeURIComponent(title.replace(/\s+/g, "_"))}`,
          6500,
        );
        const d = await r.json();
        if (!d?.extract || d.type === "disambiguation") return null;
        return {
          title: d.title,
          extract: d.extract.slice(0, 320) + (d.extract.length > 320 ? "…" : ""),
          thumbnail: safeHttps(d.thumbnail?.source || ""),
          url: safeHttps(d.content_urls?.desktop?.page || ""),
        };
      } catch {
        return null;
      }
    };
    const [en, zh] = await Promise.all([
      fetchSum("en", word),
      zhHint ? fetchSum("zh", zhHint) : Promise.resolve(null),
    ]);
    return { type: "wiki", word, en, zh };
  }

  async function enrichAudioClient(word) {
    const phonetics = [];
    const extraDefs = [];
    try {
      const r = await fetchWithTimeout(
        `https://api.dictionaryapi.dev/api/v2/entries/en/${encodeURIComponent(word)}`,
        6500,
      );
      const data = await r.json();
      if (Array.isArray(data)) {
        const seenAudio = new Set();
        for (const item of data) {
          for (const ph of item.phonetics || []) {
            const audio = safeHttps(ph.audio || "");
            if (!audio || seenAudio.has(audio)) continue;
            seenAudio.add(audio);
            const region = /-uk\.mp3|british/i.test(audio)
              ? "uk"
              : /-us\.mp3|american/i.test(audio)
                ? "us"
                : "gen";
            phonetics.push({ text: ph.text || "", audio, region });
          }
          for (const m of item.meanings || []) {
            for (const def of (m.definitions || []).slice(0, 2)) {
              if (extraDefs.length < 6) {
                extraDefs.push({
                  pos: m.partOfSpeech || "",
                  def: def.definition || "",
                  example: def.example || "",
                });
              }
            }
          }
        }
      }
    } catch {}
    return { type: "audio", word, phonetics, extraDefs };
  }

  /* ==================== AUDIO PLAYBACK ==================== */
  function playAudio(region, word) {
    const realUrl = state.audioMap[region] || state.audioMap.gen;
    if (realUrl) {
      const audio = new Audio(realUrl);
      audio.playbackRate = state.slowSpeech ? 0.75 : 1;
      audio.play().catch(() => speakFallback(region, word));
      return;
    }
    speakFallback(region, word);
  }

  function speakFallback(region, word) {
    if (!("speechSynthesis" in window)) {
      toast("当前浏览器不支持语音合成");
      return;
    }
    window.speechSynthesis.cancel();
    const u = new SpeechSynthesisUtterance(word);
    u.lang = region === "uk" ? "en-GB" : "en-US";
    u.rate = state.slowSpeech ? 0.72 : 0.96;
    const voices = window.speechSynthesis.getVoices();
    const match = voices.find((v) => v.lang.toLowerCase().startsWith(u.lang.toLowerCase()));
    if (match) u.voice = match;
    window.speechSynthesis.speak(u);
  }

  /* ==================== FAMILY GRAPH ==================== */
  function destroyGraph() {
    state.tree?.destroy();
    state.tree = null;
    state.cy?.destroy();
    state.cy = null;
  }

  function visitNode(word) {
    if (word === state.currentWord) {
      if (state.view === "tree") switchView("lookup");
      return;
    }
    lookupWord(word, { view: state.view });
  }

  function renderGraph(entry) {
    const container = $("#cyCanvas");
    if (!container || state.currentEntry !== entry) return;
    destroyGraph();
    container.replaceChildren();
    const g = entry.family.graph;
    const network = state.graphLayout === "cose" && typeof window.cytoscape === "function";
    container.classList.toggle("network", network);
    $("#graphZoom").hidden = !network;
    $$("[data-layout]").forEach(btn => {
      const selected = (btn.dataset.layout === "cose") === network;
      btn.classList.toggle("is-active", selected);
      btn.setAttribute("aria-pressed", selected);
    });
    if (!network) {
      state.tree = new window.WordFamilyTree(container, entry.family, visitNode);
      return;
    }
    const ids = new Set(g.nodes.map(n => n.id));
    const measure = document.createElement("canvas").getContext("2d");
    const nodeWidth = n => {
      measure.font = (n.role === "current" ? "700 15px " : "600 14px ") + cssVar("--font-sans");
      return Math.max(42, Math.ceil(measure.measureText(n.label).width) + 4);
    };
    const elements = [
      ...g.nodes.map((n) => ({
        data: {
          id: n.id,
          label: n.label,
          width: nodeWidth(n),
          role: n.role,
          gloss: n.gloss || "",
        },
      })),
      ...g.edges
        .filter(e => e.source !== e.target && ids.has(e.source) && ids.has(e.target))
        .map(e => ({
          data: {
            source: e.source,
            target: e.target,
            affix: e.affix || "",
          },
        })),
    ];

    state.cy = window.cytoscape({
      container,
      elements,
      minZoom: 0.25,
      maxZoom: 2.2,
      layout: { name: "preset" },
    });
    styleCytoscape();
    const cy = state.cy;
    const layout = cy.layout({
      name: "cose", animate: false, fit: false, nodeDimensionsIncludeLabels: true,
      idealEdgeLength: 68, nodeRepulsion: 18000, nodeOverlap: 24,
      componentSpacing: 60, gravity: 0.3, numIter: 1000,
    });
    layout.one("layoutstop", () => {
      if (cy !== state.cy) return;
      // Always fit from the original positions so repeated rotations don't
      // distort the layout or compound successive resizes.
      const points = cy.nodes().map(n => ({ ...n.position() }));
      const observer = new ResizeObserver(() => {
        if (cy !== state.cy || !container.clientWidth) return;
        cy.resize();
        arrangeNetwork(cy, points);
      });
      observer.observe(container);
      cy.one("destroy", () => observer.disconnect());
    });
    layout.run();
    state.cy.on("tap", "node", ev => visitNode(ev.target.data("id")));
    state.cy.on("mouseover", "node", () => (container.style.cursor = "pointer"));
    state.cy.on("mouseout", "node", () => (container.style.cursor = "default"));
  }

  // CoSE often packs long headwords into a tall, thin strip. Rotate its
  // positions (never the text), then fit both axes while separating labels.
  function arrangeNetwork(cy, points) {
    const nodes = cy.nodes();
    const sizes = nodes.map(n => n.outerWidth() + 16);
    const width = Math.max(210, cy.width() - Math.max(...sizes) - 32);
    const height = Math.max(200, cy.height() - 90);
    const fitAxis = (values, span) => {
      const low = Math.min(...values);
      const range = Math.max(...values) - low;
      return values.map(v => range < 1 ? 0 : (v - low) * span / range);
    };
    let best = null;
    for (let step = 0; step < 18; step++) {
      const angle = step * Math.PI / 18;
      const c = Math.cos(angle), s = Math.sin(angle);
      const x = fitAxis(points.map(p => c * p.x - s * p.y), width);
      const y = fitAxis(points.map(p => s * p.x + c * p.y), height);
      let gap = Infinity;
      for (let i = 0; i < nodes.length; i++) {
        for (let j = 0; j < i; j++) {
          gap = Math.min(gap, Math.max(
            Math.abs(x[i] - x[j]) / ((sizes[i] + sizes[j]) / 2),
            Math.abs(y[i] - y[j]) / 60,
          ));
        }
      }
      if (!best || gap > best.gap) best = { x, y, gap };
    }
    const scale = 1 / Math.max(.35, Math.min(1, best.gap));
    nodes.positions((_, i) => ({ x: best.x[i] * scale, y: best.y[i] * scale }));
    cy.fit(undefined, 20);
  }

  function styleCytoscape() {
    if (!state.cy) return;
    const ink = cssVar("--ink");
    const bg = cssVar("--surface");
    const teal = cssVar("--teal");
    const amber = cssVar("--amber");
    const muted = cssVar("--ink-muted");
    const line = cssVar("--border-strong");

    state.cy
      .style()
      .clear()
      .selector("node")
      .style({
        label: "data(label)",
        "font-family": "-apple-system, BlinkMacSystemFont, PingFang SC, sans-serif",
        "font-size": 14,
        "font-weight": 500,
        color: ink,
        "text-valign": "center",
        "text-halign": "center",
        "background-color": bg,
        "border-width": 1.6,
        "border-color": line,
        shape: "round-rectangle",
        padding: "7px",
        width: "data(width)",
        height: 20,
      })
      .selector('node[role="ancestor"]')
      .style({
        "border-color": teal,
        "background-color": cssVar("--teal-soft"),
        color: teal,
        "font-weight": 600,
      })
      .selector('node[role="child"]')
      .style({
        "border-color": amber,
        "background-color": cssVar("--amber-soft"),
        color: amber,
      })
      .selector('node[role="current"]')
      .style({
        "border-color": teal,
        "border-width": 2.4,
        "background-color": teal,
        color: cssVar("--on-teal"),
        "font-weight": 700,
        "font-size": 15,
        padding: "9px",
      })
      .selector("edge")
      .style({
        width: 1.5,
        "line-color": line,
        "target-arrow-color": line,
        "target-arrow-shape": "triangle",
        "curve-style": "bezier",
        label: "data(affix)",
        "font-size": 12,
        color: muted,
        "text-background-color": cssVar("--surface-alt"),
        "text-background-opacity": 0.9,
        "text-background-padding": "2px",
      })
      .update();
  }

  /* ==================== ENTRY RENDERING ==================== */
  function showSearch(view = "lookup") {
    // Invalidate a pending entry before returning to the empty search screen.
    state.lookupId++;
    destroyGraph();
    state.currentEntry = null;
    state.currentWord = null;
    const stage = $("#entryStage");
    stage.hidden = true;
    stage.removeAttribute("aria-busy");
    stage.replaceChildren();
    $("#searchInput").value = "";
    const url = new URL(location.href);
    url.searchParams.delete("w");
    url.hash = view === "tree" ? "tree" : "";
    history.replaceState(null, "", url);
    switchView(view);
  }

  async function lookupWord(word, { initial = false, view = "lookup" } = {}) {
    const clean = word.trim();
    if (!clean) return;
    const id = ++state.lookupId;
    const stage = $("#entryStage");
    hideSuggest();
    $("#searchInput").value = clean;
    $("#searchInput").blur();
    destroyGraph();
    state.currentEntry = null;
    state.currentWord = null;
    stage.hidden = false;
    switchView(view);
    if (!initial) {
      const url = new URL(location.href);
      url.searchParams.set("w", clean);
      url.hash = view;
      if (url.href !== location.href) history.pushState(null, "", url);
    }
    stage.setAttribute("aria-busy", "true");
    stage.innerHTML = '<div class="card leaf-paper"><div class="loading-state" role="status">正在查词…</div></div>';

    await state.ready;
    if (id !== state.lookupId) return;
    const res = await apiEntry(clean);
    if (id !== state.lookupId) return;
    stage.removeAttribute("aria-busy");
    if (!res.ok) {
      const busy = res.status === 429;
      const offline = res.status >= 500;
      const title = busy ? "查询频繁，请稍后重试" : offline ? "暂时无法连接词库" : `未找到 “${clean}”`;
      const choices = (res.suggestions || []).map(s =>
        `<button type="button" class="chip" data-lookup="${esc(s)}">${esc(s)}</button>`).join("");
      stage.innerHTML = `
        <div class="card entry-main leaf-paper" role="status">
          <h2>${esc(title)}</h2>
          <p>${busy ? "请稍等一分钟再查询。" : offline ? "请检查网络连接后再试。" :
            state.mode === "demo" ? "目前只可查询演示词库中的单词。" : choices ? "你可能在找" : "请检查拼写，或试试英文原形。"}</p>
          <div class="chip-group">${offline ? `<button class="ghost-btn" data-lookup="${esc(clean)}">重试</button>` : choices}</div>
        </div>`;
      bindLookupChips(stage);
      return;
    }

    const entry = res.entry;
    state.currentWord = entry.headword;
    state.currentEntry = entry;
    state.audioMap = {};
    recordHistory(entry.headword, entry.core?.[0]?.gloss || "");

    renderEntry(entry);
    state.audioRequest = enrichAndWireAudio(entry.headword);
    renderEnrichmentTab(state.currentEnrichTab);
  }

  async function enrichAndWireAudio(word) {
    const data = await loadEnrichment(word, "audio", state.currentEntry);
    if (!data?.phonetics?.length || state.currentWord !== word) return;
    for (const p of data.phonetics) {
      if (p.audio && !state.audioMap[p.region]) state.audioMap[p.region] = p.audio;
    }
    if (state.audioMap.uk) $(".audio-btn[data-region='uk']")?.classList.add("has-real");
    if (state.audioMap.us) $(".audio-btn[data-region='us']")?.classList.add("has-real");
  }

  function highlightTerm(sentence, word) {
    const key = word.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    return sentence.split(new RegExp("(" + key + ")", "ig"))
      .map((s, i) => i % 2 ? "<mark>" + esc(s) + "</mark>" : esc(s)).join("");
  }

  function renderEntry(e) {
    const saved = Object.hasOwn(state.wordbook, e.headword.toLowerCase());
    const hasGraph = (e.family?.graph?.nodes?.length || 0) > 1;
    const uk = e.ipa?.uk || "";
    const us = e.ipa?.us || "";
    const gen = e.ipa?.gen || "";

    const ipaHtml = `
      <div class="ipa-row">
        <button type="button" class="audio-btn" data-region="uk" title="播放英式发音">
          <i data-lucide="volume-2"></i><span>英</span>${uk ? `<span class="ipa">${esc(uk)}</span>` : gen ? `<span class="ipa">${esc(gen)}</span>` : ""}
        </button>
        <button type="button" class="audio-btn" data-region="us" title="播放美式发音">
          <i data-lucide="volume-2"></i><span>美</span>${us ? `<span class="ipa">${esc(us)}</span>` : ""}
        </button>
        <button type="button" class="ghost-btn rate-toggle ${state.slowSpeech ? "is-active" : ""}" id="slowToggle">
          0.75× 慢速
        </button>
      </div>`;

    const coreHtml = (e.core || [])
      .map((c) => {
        const showPos = c.pos && c.pos !== c.gloss && !String(c.gloss || "").startsWith(c.pos);
        return `<div class="core-item">${showPos ? `<span class="pos-pill">${esc(c.pos)}</span>` : ""}${esc(c.gloss)}</div>`;
      })
      .join("");

    const hint = e.notes?.find(n => n.kind === "hint" && n.body);
    const parts = e.morphemes || [];
    const morphHtml = parts.length
      ? `<section class="morph-section">
          <h2 class="block-title"><span><i data-lucide="layers"></i>构词拆解</span></h2>
          <div class="morph-strip">
            ${parts.map(m => {
              const cls = m.part.endsWith("-") ? "prefix" : m.part.startsWith("-") ? "suffix" : "stem";
              const link = m.clickable || state.morphemes.some(x => x.part === m.part);
              const title = [m.kind, m.gloss].filter(Boolean).join(" · ");
              const content = `<span class="morph-part">${esc(m.part)}</span>
                <span class="morph-meta">${esc(m.kind)}</span>`;
              return link
                ? `<button type="button" class="morph-block ${cls}" title="${esc(title)}" data-morph-jump="${esc(m.part)}">${content}</button>`
                : `<span class="morph-block ${cls}" title="${esc(title)}">${content}</span>`;
            }).join('<span class="morph-plus" aria-hidden="true">+</span>')}
          </div>
          ${hint ? `<p class="morph-hint">${esc(hint.body)}</p>` : ""}
          ${parts.some(m => m.gloss) ? `<details class="part-key" ${hint ? "" : "open"}>
            <summary>语素含义</summary>
            ${parts.filter(m => m.gloss).map(m => `<div><b>${esc(m.part)}</b>${esc(m.gloss)}</div>`).join("")}
          </details>` : ""}
        </section>`
      : "";

    const lemmaHtml = e.lemma?.length
      ? `<div class="kv-row"><span class="kv-label">原形</span><div class="chip-group">${e.lemma
          .map(
            (l) =>
              `<button type="button" class="chip" data-lookup="${esc(l.w)}"><strong>${esc(l.w)}</strong>${l.gloss ? ` <span>${esc(l.gloss)}</span>` : ""} <small>${esc((l.kinds || []).join("/"))}</small></button>`,
          )
          .join("")}</div></div>`
      : "";

    const fam = e.family || {};
    const famHtml =
      fam.parents?.length || fam.path?.length || fam.children?.length || fam.peers?.length
        ? `<div class="entry-section">
            <div class="block-title"><span>词族脉络</span></div>
            ${fam.parents?.length ? `<div class="kv-row"><span class="kv-label">基础词</span><div class="chip-group">${fam.parents.map((p) => `<button type="button" class="chip" data-lookup="${esc(p.w)}">${esc(p.w)}${p.gloss ? ` <small>${esc(p.gloss)}</small>` : ""}</button>`).join("")}</div></div>` : ""}
            ${fam.path?.length > 2 ? `<div class="kv-row"><span class="kv-label">派生路径</span><div class="path-row">${fam.path.map((p, i) => `${i > 0 ? '<span class="path-arrow">→</span>' : ""}<button type="button" class="chip ${p === e.headword ? "blue" : ""}" data-lookup="${esc(p)}">${esc(p)}</button>`).join("")}</div></div>` : ""}
            ${fam.children?.length ? `<div class="kv-row"><span class="kv-label">直接派生</span><div class="chip-group">${fam.children.map((c) => { const w = typeof c === "string" ? c : c.w; return `<button type="button" class="chip" data-lookup="${esc(w)}">${esc(w)}</button>`; }).join("")}</div></div>` : ""}
            ${fam.peers?.length ? `<div class="kv-row"><span class="kv-label">同族词汇</span><div class="chip-group">${fam.peers.map((p) => { const w = typeof p === "string" ? p : p.w; return `<button type="button" class="chip" data-lookup="${esc(w)}">${esc(w)}</button>`; }).join("")}</div></div>` : ""}
          </div>`
        : "";

    const formsHtml = e.forms?.length
      ? `<div class="entry-section"><div class="kv-row"><span class="kv-label">词形变化</span><div class="chip-group">${e.forms.map((f) => `<button type="button" class="chip" data-lookup="${esc(f.w)}">${esc(f.w)} <small>${esc((f.kinds || []).join("/"))}</small></button>`).join("")}</div></div></div>`
      : "";

    const detailsHtml = e.details?.length
      ? `<div class="entry-section">
          <div class="block-title"><span>释义与用法</span></div>
          ${e.details
            .map(
              (d) =>
                `<div class="detail-item">${d.pos ? `<span class="pos-pill">${esc(d.pos)}</span>` : ""}<span class="d-gloss">${esc(d.gloss)}</span><span class="d-expl">${esc(d.expl)}</span>${d.usage ? `<details class="usage"><summary>用法</summary>${esc(d.usage)}</details>` : ""}</div>`,
            )
            .join("")}
        </div>`
      : "";

    const extraZhHtml = e.extraZh?.length
      ? `<div class="entry-section">
          <div class="block-title"><span>其他来源中文释义</span></div>
          ${e.extraZh
            .map(
              (g) =>
                `<div class="detail-item"><span class="pos-pill">${esc(SOURCE_NAMES[g.src] || g.src)}</span>${(g.items || [])
                  .map((it) => `${it.pos ? `<small style="color:var(--ink-muted);margin-right:4px">${esc(it.pos)}</small>` : ""}${esc(it.gloss)}`)
                  .join("；")}</div>`,
            )
            .join("")}
        </div>`
      : "";

    const examples = e.examples || [];
    const example = ex => `<div class="ex-card">
      <div class="ex-en" lang="en">${highlightTerm(ex.en || "", e.headword)}</div>
      ${ex.zh ? `<div class="ex-zh">${esc(ex.zh)}</div>` : ""}
    </div>`;
    const examplesHtml = examples.length
      ? `<section class="examples">
          <h2 class="block-title"><span><i data-lucide="book-open"></i>${examples[0].zh ? "双语例句" : "例句"}</span></h2>
          ${example(examples[0])}
          ${examples.length > 1 ? `<details><summary>更多例句 · ${examples.length - 1}</summary>${examples.slice(1).map(example).join("")}</details>` : ""}
        </section>`
      : "";

    const enDefsHtml = e.enDefs?.length
      ? `<div class="entry-section">
          <div class="block-title"><span>英文释义与专业定义</span></div>
          ${e.enDefs
            .map(
              (d) =>
                `<div class="detail-item"><span class="pos-pill">${esc(SOURCE_NAMES[d.src] || d.src)}${d.code ? ` ${esc(d.code)}` : ""}</span>${esc(d.gloss)}</div>`,
            )
            .join("")}
        </div>`
      : "";

    const relLabels = [
      ["synonym", "近义词"],
      ["antonym", "反义词"],
      ["hypernym", "上位词"],
      ["alternative_form", "异拼"],
    ];
    const relsRows = relLabels
      .filter(([k]) => e.relations?.[k]?.length)
      .map(
        ([k, label]) =>
          `<div class="kv-row"><span class="kv-label">${label}</span><div class="chip-group">${e.relations[k].map((v) => `<button type="button" class="chip" data-lookup="${esc(v)}">${esc(v)}</button>`).join("")}</div></div>`,
      )
      .join("");
    const collsHtml = e.collocations?.length
      ? `<div class="kv-row"><span class="kv-label">相关短语</span><div class="chip-group">${e.collocations.map((v) => `<button type="button" class="chip" data-lookup="${esc(v)}">${esc(v)}</button>`).join("")}</div></div>`
      : "";
    const relSection =
      relsRows || collsHtml ? `<div class="entry-section">${relsRows}${collsHtml}</div>` : "";

    const notes = (e.notes || []).filter(n => !morphHtml || n !== hint);
    const notesHtml = notes.length
      ? `<div class="entry-section">${notes
          .map(
            (n) =>
              `<div class="note-box"><strong>${n.kind === "hint" ? "构词提示" : n.kind === "memory" ? "记忆线索" : "用法提示"}</strong>${esc(n.body)}</div>`,
          )
          .join("")}</div>`
      : "";

    const etyHtml = e.etymology?.body
      ? `<div class="entry-section"><div class="block-title"><span>词源</span></div><p class="ety-text">${esc(e.etymology.body)}</p></div>`
      : "";

    const footerSources = (e.sources || []).map((s) => SOURCE_NAMES[s] || s).join(" · ");

    const rootWord = fam.path?.[0] || e.headword;
    const intro = hasGraph ? `${esc(rootWord)} <b>·</b> 词族` : "WordFamily <b>·</b> 英汉词典";
    const part = state.morphemes.find(m => m.part === e.headword);
    const atlasLink = part ? `<button type="button" class="ghost-btn" data-morph-jump="${esc(part.part)}">查看词缀图鉴 · ${part.count.toLocaleString()} 个成员词 →</button>` : "";
    const words = [...new Set(e.headword.trim().split(/\s+/))];
    const phraseHtml = words.length > 1 ? `
      <div class="kv-row"><span class="kv-label">分词查询</span>
        ${words.map(word => `<button type="button" class="chip" data-lookup="${esc(word)}">${esc(word)}</button>`).join("")}
      </div>` : "";
    const graphHtml = hasGraph ? `
      <section class="graph-card" id="graphCard">
        <div class="block-title">
          <span><i data-lucide="network"></i>词族图谱 <small>${fam.graph.nodes.length} 词</small></span>
          <div class="graph-toolbar">
            <button type="button" class="graph-btn" data-layout="tree">层级</button>
            <button type="button" class="graph-btn" title="查看包含交叉派生关系的完整网络" data-layout="cose">网络</button>
            <button type="button" class="graph-btn" id="graphFull" aria-label="展开图谱" title="展开图谱"><i data-lucide="expand"></i></button>
          </div>
        </div>
        <div id="cyCanvas" class="cy-canvas" role="group" aria-label="${esc(rootWord)} 的词族关系"></div>
        <div class="graph-legend">
          <span><i class="legend-dot current"></i>当前词</span>
          <span><i class="legend-dot ancestor"></i>基础词</span>
          <span><i class="legend-dot child"></i>直接派生</span>
          <span><i class="legend-dot peer"></i>其他同族词</span>
        </div>
        <div class="graph-toolbar" id="graphZoom" hidden>
          <button type="button" class="graph-btn" id="graphZoomIn" aria-label="放大">+</button>
          <button type="button" class="graph-btn" id="graphZoomOut" aria-label="缩小">−</button>
          <button type="button" class="graph-btn" id="graphFit">适应</button>
        </div>
      </section>` : "";
    const study = morphHtml + examplesHtml + lemmaHtml + atlasLink + phraseHtml;
    // Sparse entries can use the left column for their actual definitions.
    const reading = study || (hasGraph ? detailsHtml || enDefsHtml || etyHtml || formsHtml || famHtml : "");
    const sections = items => items.filter(section => section && section !== reading).join("");
    const more = sections([detailsHtml, enDefsHtml, extraZhHtml, notesHtml, etyHtml]);
    const related = sections([formsHtml, famHtml, relSection]);
    const html = `
      <article class="entry-sheet card">
        <header class="entry-cover">
          <div class="eyebrow">${intro}</div>
          ${e.matchedFrom ? `<div class="matched-banner">由屈折形式 <strong>${esc(e.matchedFrom)}</strong> 跳转至原形</div>` : ""}
          <div class="head-row">
            <h1 class="headword${e.headword.length > 16 ? " long" : ""}" lang="en">${esc(e.headword)}</h1>
            <button type="button" class="icon-btn ${saved ? "is-active" : ""}" id="saveWordBtn" aria-pressed="${saved}" title="收藏到生词本" aria-label="收藏到生词本">
              <i data-lucide="${saved ? "bookmark-check" : "bookmark"}"></i>
            </button>
          </div>
          ${coreHtml ? `<div class="core-list">${coreHtml}</div>` : ""}
          ${ipaHtml}
        </header>
        <div class="reading-grid ${hasGraph ? "" : "no-family"}">
          ${reading ? `<div class="study">${reading}</div>` : ""}
          ${graphHtml || `<div class="graph-empty"><span>这个词条暂无派生关系。</span>
            <button type="button" class="chip" id="newTreeSearch">搜索其他词族</button></div>`}
        </div>
        <div class="sheet-footer">
          <span>${esc(footerSources)}</span>
          <div class="entry-actions">
            <button type="button" class="ghost-btn" id="copyMdBtn" title="复制 Markdown 笔记"><i data-lucide="copy"></i>笔记</button>
            <button type="button" class="ghost-btn" id="copyLinkBtn" title="复制直达链接"><i data-lucide="link"></i>分享</button>
          </div>
        </div>
      </article>
      <div class="entry-details${more ? "" : " enrich-only"}">
        ${more ? `<article class="card entry-main">${more}</article>` : ""}
        <aside>
          <div class="card enrich-card">
          <div class="block-title"><span><i data-lucide="globe"></i>拓展阅读</span></div>
          <div class="enrich-tabs" role="group" aria-label="拓展阅读栏目">
            <button type="button" class="enrich-tab ${state.currentEnrichTab === "papers" ? "is-active" : ""}" data-enrich="papers">
              <i data-lucide="file-text"></i>论文语境
            </button>
            <button type="button" class="enrich-tab ${state.currentEnrichTab === "collocations" ? "is-active" : ""}" data-enrich="collocations">
              <i data-lucide="link-2"></i>高频搭配
            </button>
            <button type="button" class="enrich-tab ${state.currentEnrichTab === "wiki" ? "is-active" : ""}" data-enrich="wiki">
              <i data-lucide="book-open"></i>双语百科
            </button>
            <button type="button" class="enrich-tab ${state.currentEnrichTab === "audio" ? "is-active" : ""}" data-enrich="audio">
              <i data-lucide="headphones"></i>语音与拓展
            </button>
          </div>
          <div id="enrichBody" class="enrich-body" aria-live="polite">
            选择上方栏目，查看相关论文、常见搭配、百科或发音。
          </div>
          </div>
          ${related ? `<section class="card entry-main">${related}</section>` : ""}
        </aside>
      </div>`;

    $("#entryStage").innerHTML = html;
    if (state.view === "tree" || state.view === "lookup") {
      document.title = e.headword + " · WordFamily 词族词典";
    }
    syncGraphMode();
    refreshIcons();
    bindLookupChips($("#entryStage"));
    $("#newTreeSearch")?.addEventListener("click", () => showSearch("tree"));

    // Audio buttons
    $$(".audio-btn", $("#entryStage")).forEach((btn) =>
      btn.addEventListener("click", async () => {
        if (!Object.keys(state.audioMap).length) {
          btn.disabled = true;
          state.audioRequest ||= enrichAndWireAudio(e.headword);
          await state.audioRequest;
          btn.disabled = false;
        }
        if (state.currentEntry === e) playAudio(btn.dataset.region, e.headword);
      }),
    );
    $("#slowToggle")?.addEventListener("click", (ev) => {
      state.slowSpeech = !state.slowSpeech;
      ev.currentTarget.classList.toggle("is-active", state.slowSpeech);
    });

    // Save / Copy actions
    $("#saveWordBtn")?.addEventListener("click", () => toggleSaveWord(e));
    $("#copyMdBtn")?.addEventListener("click", () => copyMarkdown(e));
    $("#copyLinkBtn")?.addEventListener("click", () => {
      const u = `${location.origin}${location.pathname}?w=${encodeURIComponent(e.headword)}#lookup`;
      navigator.clipboard?.writeText(u).then(
        () => toast("已复制直达链接"),
        () => toast(u),
      );
    });

    // Morpheme jump
    $$("[data-morph-jump]", $("#entryStage")).forEach((btn) =>
      btn.addEventListener("click", () => {
        const part = btn.dataset.morphJump;
        const m = state.morphemes.find((x) => x.part === part);
        if (m) {
          state.activeMorphemeCat = m.category;
          state.activeMorpheme = m.part;
          $("#morphemeSearch").value = "";
          switchView("morphemes");
        } else {
          lookupWord(part);
        }
      }),
    );

    if (hasGraph) {
      requestAnimationFrame(() => renderGraph(e));
      $$("[data-layout]", $("#graphCard")).forEach(btn =>
        btn.addEventListener("click", () => {
          state.graphLayout = btn.dataset.layout;
          renderGraph(e);
        }),
      );
      const zoom = factor => {
        const cy = state.cy;
        if (cy) cy.zoom({ level: cy.zoom() * factor, renderedPosition: { x: cy.width() / 2, y: cy.height() / 2 } });
      };
      $("#graphZoomIn").addEventListener("click", () => zoom(1.25));
      $("#graphZoomOut").addEventListener("click", () => zoom(0.8));
      $("#graphFit").addEventListener("click", () => state.cy?.fit(undefined, 24));
      $("#graphFull").addEventListener("click", () => switchView(state.view === "tree" ? "lookup" : "tree"));
    }

    // Enrichment tabs
    $$(".enrich-tab", $("#entryStage")).forEach((tab) =>
      tab.addEventListener("click", () => {
        state.currentEnrichTab = tab.dataset.enrich;
        $$(".enrich-tab", $("#entryStage")).forEach((t) => t.classList.toggle("is-active", t === tab));
        renderEnrichmentTab(state.currentEnrichTab);
      }),
    );
  }

  async function renderEnrichmentTab(type) {
    const body = $("#enrichBody");
    const entry = state.currentEntry;
    if (!body || !entry) return;
    body.innerHTML = '<div class="loading-state">正在从免费公开源实时获取…</div>';
    const data = await loadEnrichment(entry.headword, type, entry);
    if (state.currentEntry !== entry || state.currentEnrichTab !== type) return;
    if (!data) {
      body.innerHTML = '<div class="empty-state">外部源暂时不可达或网络受限，主词条仍可离线正常使用。</div>';
      return;
    }

    if (type === "papers") {
      if (!data.items?.length) {
        body.innerHTML = '<div class="empty-state">未检索到包含该词的公开论文片段。</div>';
        return;
      }
      const rx = new RegExp(`(${entry.headword.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")})`, "ig");
      body.innerHTML = data.items
        .map((p) => {
          const href = safeHttps(p.url);
          const snip = p.snippet ? esc(p.snippet).replace(rx, "<mark>$1</mark>") : "";
          return `<div class="enrich-item">
            <h4>${href ? `<a href="${href}" target="_blank" rel="noopener noreferrer">${esc(p.title)} ↗</a>` : esc(p.title)}</h4>
            <div class="enrich-meta">${esc(p.source)}${p.journal ? ` · ${esc(p.journal)}` : ""}${p.year ? ` · ${esc(p.year)}` : ""}${p.citations != null ? ` · 引用 ${esc(p.citations)}` : ""}</div>
            ${snip ? `<p class="enrich-snippet">${snip}</p>` : ""}
          </div>`;
        })
        .join("");
      return;
    }

    if (type === "collocations") {
      const blocks = [
        ["常见前置修饰词", data.modifiers],
        ["常见搭配名词", data.nouns],
        ["语境关联词", data.triggers],
        ["语义近邻", data.related],
      ].filter(([, arr]) => arr?.length);
      if (!blocks.length) {
        body.innerHTML = '<div class="empty-state">Datamuse 暂无该词搭配数据。</div>';
        return;
      }
      body.innerHTML = blocks
        .map(
          ([label, arr]) =>
            `<div class="kv-row" style="margin-bottom:10px"><span class="kv-label" style="width:100%">${label}</span><div class="chip-group">${arr
              .map((w) => `<button type="button" class="chip" data-lookup="${esc(w)}">${esc(w)}</button>`)
              .join("")}</div></div>`,
        )
        .join("");
      bindLookupChips(body);
      return;
    }

    if (type === "wiki") {
      const items = [
        ["ZH 维基百科", data.zh],
        ["EN Wikipedia", data.en],
      ].filter(([, v]) => v?.extract);
      if (!items.length) {
        body.innerHTML = '<div class="empty-state">未命中中英文维基百科摘要。</div>';
        return;
      }
      body.innerHTML = items
        .map(([label, v]) => {
          const href = safeHttps(v.url);
          const thumb = safeHttps(v.thumbnail);
          return `<div class="wiki-block">
            ${thumb ? `<img class="wiki-thumb" src="${thumb}" alt="" loading="lazy" />` : ""}
            <div>
              <div class="enrich-meta">${esc(label)} · ${esc(v.title)}</div>
              <p class="enrich-snippet">${esc(v.extract)}</p>
              ${href ? `<a style="font-size:12px" href="${href}" target="_blank" rel="noopener noreferrer">阅读完整条目 ↗</a>` : ""}
            </div>
          </div>`;
        })
        .join("");
      return;
    }

    if (type === "audio") {
      const phHtml = data.phonetics?.length
        ? `<div class="kv-row" style="margin-bottom:10px"><span class="kv-label" style="width:100%">真人音频源（Free Dictionary API）</span><div class="chip-group">${data.phonetics
            .map((p) => {
              const label = p.region === "uk" ? "英音 MP3" : p.region === "us" ? "美音 MP3" : "音频 MP3";
              return `<button type="button" class="audio-btn has-real" data-mp3="${esc(safeHttps(p.audio))}"><i data-lucide="play"></i>${label}${p.text ? ` <span class="ipa">${esc(p.text)}</span>` : ""}</button>`;
            })
            .join("")}</div></div>`
        : '<div class="muted-meta" style="margin-bottom:8px">未找到真人 MP3，顶部按钮将自动使用浏览器语音合成（Web Speech）。</div>';
      const defHtml = data.extraDefs?.length
        ? data.extraDefs
            .map(
              (d) =>
                `<div class="enrich-item"><div class="enrich-meta">${esc(d.pos)}</div><p class="enrich-snippet">${esc(d.def)}</p>${d.example ? `<p class="enrich-snippet" style="font-style:italic;margin-top:3px">“${esc(d.example)}”</p>` : ""}</div>`,
            )
            .join("")
        : "";
      body.innerHTML = phHtml + defHtml;
      refreshIcons();
      $$("[data-mp3]", body).forEach((b) =>
        b.addEventListener("click", () => {
          const u = safeHttps(b.dataset.mp3);
          if (u) new Audio(u).play().catch(() => toast("音频播放失败"));
        }),
      );
    }
  }

  function bindLookupChips(root) {
    $$("[data-lookup]", root).forEach((btn) =>
      btn.addEventListener("click", () => submitLookup(btn.dataset.lookup)),
    );
  }

  function submitLookup(word) {
    lookupWord(word, { view: state.view === "tree" ? "tree" : "lookup" });
  }

  function copyMarkdown(e) {
    const ipa = [e.ipa?.uk && `英 ${e.ipa.uk}`, e.ipa?.us && `美 ${e.ipa.us}`].filter(Boolean).join(" · ");
    const core = (e.core || []).map((c) => `- ${c.pos ? `**${c.pos}** ` : ""}${c.gloss}`).join("\n");
    const seg = e.morphemes?.length ? e.morphemes.map((m) => `${m.part}(${m.gloss || m.kind})`).join(" + ") : "";
    const md = `## ${e.headword}\n${ipa ? `> ${ipa}\n\n` : ""}${core}\n${seg ? `\n- 构词：${seg}\n` : ""}${e.family?.path?.length ? `- 派生路径：${e.family.path.join(" → ")}\n` : ""}`;
    navigator.clipboard?.writeText(md).then(
      () => toast("已复制 Markdown 笔记"),
      () => toast("复制失败，请手动选中"),
    );
  }

  /* ==================== SUGGESTIONS ==================== */
  function hideSuggest() {
    state.suggestId++;
    $("#searchInput").removeAttribute("aria-activedescendant");
    clearTimeout(state.suggestTimer);
    state.suggestTimer = null;
    $("#suggestList").hidden = true;
    $("#searchInput").setAttribute("aria-expanded", "false");
    state.suggestIndex = -1;
  }

  async function showSuggestions(q) {
    const id = ++state.suggestId;
    const items = await apiSuggest(q);
    if (id !== state.suggestId || q !== $("#searchInput").value) return;
    state.suggestItems = items;
    state.suggestIndex = -1;
    const list = $("#suggestList");
    if (!items.length) {
      hideSuggest();
      return;
    }
    list.innerHTML = items
      .map((it, i) => {
        const showPos = it.pos && it.pos !== it.zh && !String(it.zh || "").startsWith(it.pos);
        return `
      <button type="button" class="suggest-item" role="option" id="suggest-${i}" aria-selected="false" data-idx="${i}">
        <span class="suggest-w">${esc(it.w)}</span>
        ${showPos ? `<small style="color:var(--ink-muted)">${esc(it.pos)}</small>` : ""}
        <span class="suggest-zh">${esc(it.zh || "")}</span>
        ${it.kind === "alias" ? `<span class="suggest-tag alias">→ ${esc(it.target)}</span>` : it.hasFamily ? '<span class="suggest-tag">词族</span>' : ""}
      </button>`;
      })
      .join("");
    list.hidden = false;
    $("#searchInput").setAttribute("aria-expanded", "true");
    $$(".suggest-item", list).forEach((btn) =>
      btn.addEventListener("click", (ev) => {
        ev.preventDefault();
        const item = state.suggestItems[Number(btn.dataset.idx)];
        if (item) submitLookup(item.target || item.w);
      }),
    );
  }

  /* ==================== MORPHEME EXPLORER ==================== */
  function renderMorphemeView() {
    const cats = ["all", ...new Set(state.morphemes.map(m => m.category))];
    const wrap = $("#morphemeCats");
    const total = state.morphemes.length;
    $("#morphemeSummary").textContent = total
      ? `收录 ${total} 个词根、词缀与组合形式。选择一个语素，查看它参与构成的词。`
      : "语素列表暂时不可用，请稍后刷新重试。";
    wrap.innerHTML = cats.map(c =>
      `<button type="button" class="seg-btn ${state.activeMorphemeCat === c ? "is-active" : ""}" aria-pressed="${state.activeMorphemeCat === c}" data-cat="${esc(c)}">${c === "all" ? "全部" : esc(c)}</button>`,
    ).join("");
    wrap.onclick = ev => {
      const btn = ev.target.closest("[data-cat]");
      if (!btn) return;
      state.activeMorphemeCat = btn.dataset.cat;
      state.activeMorpheme = null;
      for (const b of $$("[data-cat]", wrap)) {
        b.classList.toggle("is-active", b === btn);
        b.setAttribute("aria-pressed", b === btn);
      }
      filterAndRenderMorphemeGrid();
    };
    filterAndRenderMorphemeGrid();
  }

  function filterAndRenderMorphemeGrid() {
    const q = $("#morphemeSearch").value.trim().toLowerCase();
    const list = state.morphemes.filter(m =>
      (state.activeMorphemeCat === "all" || m.category === state.activeMorphemeCat) &&
      (!q || [m.part, m.gloss, ...(m.examples || [])].some(s => s.toLowerCase().includes(q))),
    );
    const grid = $("#morphemeGrid");
    const ranks = $("#morphemeRanks");
    $("#morphemeTotal").textContent = list.length + " 个语素";
    $(".atlas").hidden = !list.length;
    if (!list.length) {
      state.activeMorpheme = null;
      grid.innerHTML = '<div class="empty-state">没有匹配的词根或词缀</div>';
      return;
    }
    const top = [...list].sort((a, b) => b.count - a.count).slice(0, 8);
    const max = top[0].count || 1;
    $("#rankingScope").textContent = (state.mode === "demo" ? "演示数据" : "开放核心词库") +
      (list.length > top.length ? " · 前 " + top.length : "");
    ranks.innerHTML = top.map(m => `
      <button type="button" class="rank-row" data-part="${esc(m.part)}">
        <b>${esc(m.part)}</b><span class="rank-track"><i style="width:${m.count / max * 100}%"></i></span>
        <span class="rank-count">${m.count.toLocaleString()}</span>
      </button>`).join("");
    grid.innerHTML = list.map(m => `
      <button type="button" class="m-card" data-part="${esc(m.part)}">
        <span class="m-part">${esc(m.part)}</span>
        <span class="m-gloss">${esc(m.gloss)}</span>
        <span class="m-count">${esc(m.kind)} · ${m.count.toLocaleString()} 个成员词</span>
      </button>`).join("");
    const selected = list.find(m => m.part === state.activeMorpheme) || top[0];
    selectMorpheme(selected.part);
  }

  let memberQuery = 0;
  async function selectMorpheme(part) {
    const id = ++memberQuery;
    const m = state.morphemes.find(x => x.part === part);
    if (!m) return;
    state.activeMorpheme = part;
    $$("[data-part]", $("#view-morphemes")).forEach(btn => {
      btn.classList.toggle("is-active", btn.dataset.part === part);
      btn.setAttribute("aria-pressed", btn.dataset.part === part);
    });
    const detail = $("#morphemeDetail");
    detail.innerHTML = `
      <span class="eyebrow">${esc(m.kind)} <b>·</b> ${m.count.toLocaleString()} 个成员词</span>
      <h3>${esc(m.part)}</h3>
      <p>${esc(m.gloss)}</p>
      <div class="member-list"><div class="loading-state">正在加载成员词…</div></div>
      <button type="button" class="link-btn" data-lookup="${esc(m.part)}">查看语素词条 →</button>`;
    bindLookupChips(detail);
    let members = m.members || [];
    let unavailable = false;
    if (state.mode === "live") {
      try {
        const r = await fetchWithTimeout(`/api/dict/morpheme?m=${encodeURIComponent(part)}&limit=60`, 4500);
        members = (await r.json()).members || [];
      } catch {
        unavailable = true;
      }
    }
    if (id !== memberQuery || part !== state.activeMorpheme) return;
    const list = $(".member-list", detail);
    const words = members.length ? members : (m.examples || []).map(w => ({ w }));
    const rows = words.map(({ w, zh }) => `<button type="button" class="member" data-lookup="${esc(w)}">
      <span>${esc(w)}</span><small>${esc(zh || "")}</small><i data-lucide="arrow-up-right"></i></button>`);
    list.innerHTML = `${unavailable ? '<p>成员列表暂时不可用，以下为编校示例。</p>' : ""}
      ${!members.length && words.length && !unavailable ? '<small>编校示例</small>' : ""}
      ${rows.slice(0, 3).join("") || '<p>暂无已标注的成员词。</p>'}
      ${rows.length > 3 ? `<details><summary>更多成员词 · ${rows.length - 3}</summary>${rows.slice(3).join("")}</details>` : ""}`;
    bindLookupChips(list);
    refreshIcons();
  }

  /* ==================== READER VIEW ==================== */
  function analyzeReaderText() {
    const text = ($("#readerInput").value || "").trim();
    if (!text) {
      toast("请先粘贴一段英文文本");
      return;
    }
    const demo = window.WF_DEMO;
    const vocab = demo?.entries || {};
    const aliases = demo?.aliases || {};
    const tokens = text.split(/([A-Za-z][A-Za-z-]{2,})/);
    let hitCount = 0;
    const seenHits = new Set();

    const html = tokens
      .map((tok) => {
        if (!/^[A-Za-z][A-Za-z-]{2,}$/.test(tok)) return esc(tok);
        const tl = tok.toLowerCase();
        const matchKey = Object.hasOwn(vocab, tl) ? tl : Object.hasOwn(aliases, tl) ? aliases[tl] : null;
        if (matchKey) {
          hitCount++;
          seenHits.add(matchKey);
          return `<button type="button" class="rw-token" data-rw="${esc(matchKey)}" data-orig="${esc(tok)}">${esc(tok)}</button>`;
        }
        // Only the word a reader chooses is looked up remotely, never the passage.
        return state.mode === "live"
          ? `<button type="button" class="rw-token unmarked" data-rw="${esc(tl)}">${esc(tok)}</button>`
          : esc(tok);
      })
      .join("");

    const out = $("#readerOutput");
    out.innerHTML = html.replace(/\n/g, "<br>");
    out.hidden = false;
    $("#readerStats").textContent = `本地高亮 ${hitCount} 处 · ${seenHits.size} 个词条` +
      (state.mode === "live" ? " · 其他英文词也可点按查询" : "");

    $$(".rw-token", out).forEach((btn) =>
      btn.addEventListener("click", async () => {
        $$(".rw-token", out).forEach((b) => b.classList.remove("is-active"));
        btn.classList.add("is-active");
        const insp = $("#readerInspector");
        insp.innerHTML = '<div class="loading-state" role="status">正在查词…</div>';
        const res = await apiEntry(btn.dataset.rw);
        if (!btn.isConnected || !btn.classList.contains("is-active") || out.hidden) return;
        if (!res.ok) {
          insp.textContent = res.status === 429 ? "查询频繁，请稍后重试。" : res.status >= 500
            ? "词库暂时不可用。" : `没有找到 “${btn.textContent}”。`;
          return;
        }
        if (matchMedia("(max-width: 885px)").matches) insp.scrollIntoView({ block: "start" });
        const e = res.entry;
        const morph = e.morphemes?.length
          ? `<div class="morph-strip" style="margin:10px 0">${e.morphemes
              .map(
                (m, i) =>
                  `${i > 0 ? '<span class="morph-plus">+</span>' : ""}<span class="morph-block ${m.part.endsWith("-") ? "prefix" : m.part.startsWith("-") ? "suffix" : "stem"}" style="cursor:default;padding:4px 8px"><span class="morph-part" style="font-size:12.5px">${esc(m.part)}</span><span class="morph-meta">${esc(m.gloss || m.kind)}</span></span>`,
              )
              .join("")}</div>`
          : "";
        insp.innerHTML = `
          <h3 style="font-family:var(--font-serif);font-size:24px;margin:0 0 6px">${esc(e.headword)}</h3>
          ${e.ipa?.uk || e.ipa?.us ? `<div class="ipa" style="color:var(--ink-muted);margin-bottom:8px;font-family:var(--font-ipa)">${esc(e.ipa.uk ? `英 ${e.ipa.uk}` : "")} ${esc(e.ipa.us ? `美 ${e.ipa.us}` : "")}</div>` : ""}
          <div class="core-list" style="padding:10px 12px">${(e.core || []).map((c) => { const showPos = c.pos && c.pos !== c.gloss && !String(c.gloss || "").startsWith(c.pos); return `<div class="core-item" style="font-size:14px">${showPos ? `<span class="pos-pill">${esc(c.pos)}</span>` : ""}${esc(c.gloss)}</div>`; }).join("")}</div>
          ${morph}
          <div style="display:flex;gap:8px;flex-wrap:wrap;margin-top:10px">
            <button type="button" class="primary-btn" data-lookup="${esc(e.headword)}">查看完整词条与词族图 →</button>
            <button type="button" class="ghost-btn" id="readerSaveBtn" data-word="${esc(e.headword.toLowerCase())}">收藏</button>
          </div>`;
        bindLookupChips(insp);
        syncBookmarks();
        $("#readerSaveBtn")?.addEventListener("click", () => toggleSaveWord(e));
      }),
    );
  }

  /* ==================== WORDBOOK & FLASHCARDS ==================== */
  function updateWordbookBadge() {
    const n = Object.keys(state.wordbook).length;
    const badge = $("#wordbookCount");
    badge.textContent = n;
    badge.hidden = n === 0;
    syncBookmarks();
  }

  function syncBookmarks() {
    const save = $("#saveWordBtn");
    if (save && state.currentWord) {
      const saved = Object.hasOwn(state.wordbook, state.currentWord.toLowerCase());
      save.classList.toggle("is-active", saved);
      save.setAttribute("aria-pressed", saved);
      save.innerHTML = `<i data-lucide="${saved ? "bookmark-check" : "bookmark"}"></i>`;
      refreshIcons();
    }
    const readerSave = $("#readerSaveBtn");
    if (readerSave) {
      const saved = Object.hasOwn(state.wordbook, readerSave.dataset.word);
      readerSave.setAttribute("aria-pressed", saved);
      readerSave.textContent = saved ? "已收藏" : "收藏";
    }
  }

  function recordHistory(word, gloss) {
    const wl = word.toLowerCase();
    state.history = [
      { w: word, gloss: (gloss || "").slice(0, 40), ts: Date.now() },
      ...state.history.filter((x) => x.w.toLowerCase() !== wl),
    ].slice(0, 40);
    saveJSON("wf.history.v1", state.history);
    renderRecentChips();
  }

  function renderRecentChips() {
    const row = $("#recentRow");
    const wrap = $("#recentChips");
    if (!state.history.length) {
      row.hidden = true;
      return;
    }
    row.hidden = false;
    wrap.innerHTML = state.history
      .slice(0, 6)
      .map((x) => `<button type="button" class="chip" data-lookup="${esc(x.w)}">${esc(x.w)}</button>`)
      .join("");
    bindLookupChips(wrap);
  }

  function toggleSaveWord(entry) {
    const key = entry.headword.toLowerCase();
    if (Object.hasOwn(state.wordbook, key)) {
      delete state.wordbook[key];
      toast(`已从生词本移除 ${entry.headword}`);
    } else {
      state.wordbook[key] = {
        w: entry.headword,
        ipa: entry.ipa?.uk || entry.ipa?.us || entry.ipa?.gen || "",
        gloss: (entry.core || []).map((c) => {
          const showPos = c.pos && c.pos !== c.gloss && !String(c.gloss || "").startsWith(c.pos);
          return `${showPos ? c.pos + " " : ""}${c.gloss}`;
        }).join(" · "),
        morph: (entry.morphemes || []).map((m) => `${m.part}(${m.gloss || m.kind})`).join(" + "),
        family: (entry.family?.path || []).join(" → "),
        example: entry.examples?.[0] ? `${entry.examples[0].en} — ${entry.examples[0].zh}` : "",
        status: "new",
        savedAt: Date.now(),
      };
      toast(`已收藏 ${entry.headword}`);
    }
    saveJSON("wf.wordbook.v1", state.wordbook);
    updateWordbookBadge();
    if (!$("#view-wordbook").hidden) renderWordbook();
  }

  function renderWordbook() {
    const list = $("#wordbookList");
    $$("[data-wb]", $("#wordbookFilters")).forEach((b) =>
      b.classList.toggle("is-active", b.dataset.wb === state.wbFilter),
    );

    if (state.wbFilter === "history") {
      if (!state.history.length) {
        list.innerHTML = '<div class="empty-state" style="grid-column:1/-1">暂无查词历史。</div>';
        return;
      }
      list.innerHTML = state.history
        .map(
          (h) => `<div class="card wb-card">
          <div class="wb-top"><button type="button" class="wb-word" data-lookup="${esc(h.w)}">${esc(h.w)}</button></div>
          <div class="wb-zh">${esc(h.gloss)}</div>
        </div>`,
        )
        .join("");
      bindLookupChips(list);
      return;
    }

    const items = Object.values(state.wordbook)
      .filter((it) => state.wbFilter === "all" || it.status === state.wbFilter)
      .sort((a, b) => (b.savedAt || 0) - (a.savedAt || 0));

    if (!items.length) {
      list.innerHTML =
        '<div class="empty-state" style="grid-column:1/-1">查词时点选词头旁的书签，即可在这里复习或导出 Anki 卡片。</div>';
      return;
    }

    const statusLabel = { new: "待掌握", learning: "熟悉", mastered: "已掌握" };
    list.innerHTML = items
      .map(
        (it) => `<div class="card wb-card">
        <div class="wb-top">
          <button type="button" class="wb-word" data-lookup="${esc(it.w)}">${esc(it.w)}</button>
          <span class="wb-status ${esc(it.status)}">${statusLabel[it.status] || "待掌握"}</span>
        </div>
        <div class="wb-zh">${esc(it.gloss)}</div>
        ${it.morph ? `<div style="font-size:12px;color:var(--ink-muted)">${esc(it.morph)}</div>` : ""}
        <div class="wb-actions">
          <button type="button" class="ghost-btn" data-set-status="learning" data-key="${esc(it.w.toLowerCase())}">熟悉</button>
          <button type="button" class="ghost-btn" data-set-status="mastered" data-key="${esc(it.w.toLowerCase())}">已掌握</button>
          <button type="button" class="ghost-btn" data-del="${esc(it.w.toLowerCase())}">移除</button>
        </div>
      </div>`,
      )
      .join("");
    bindLookupChips(list);
    $$("[data-set-status]", list).forEach((b) =>
      b.addEventListener("click", () => {
        const item = state.wordbook[b.dataset.key];
        if (item) {
          item.status = b.dataset.setStatus;
          saveJSON("wf.wordbook.v1", state.wordbook);
          renderWordbook();
        }
      }),
    );
    $$("[data-del]", list).forEach((b) =>
      b.addEventListener("click", () => {
        delete state.wordbook[b.dataset.del];
        saveJSON("wf.wordbook.v1", state.wordbook);
        updateWordbookBadge();
        renderWordbook();
      }),
    );
  }

  function startFlashcards() {
    const queue = Object.values(state.wordbook).filter((x) => x.status !== "mastered");
    const fallback = Object.values(state.wordbook);
    state.flashQueue = queue.length ? queue : fallback;
    if (!state.flashQueue.length) {
      toast("生词本为空，先收藏几个单词吧");
      return;
    }
    state.flashIdx = 0;
    state.flashFlipped = false;
    renderFlashcard();
  }

  function renderFlashcard() {
    const panel = $("#flashcardPanel");
    if (!state.flashQueue.length || state.flashIdx >= state.flashQueue.length) {
      panel.hidden = false;
      panel.innerHTML = `<div class="fc-progress">本轮复习完成 🎉</div><button type="button" class="primary-btn" id="fcClose">关闭复习</button>`;
      $("#fcClose").addEventListener("click", () => (panel.hidden = true));
      return;
    }
    const card = state.flashQueue[state.flashIdx];
    panel.hidden = false;
    panel.innerHTML = `
      <div class="fc-progress">卡片 ${state.flashIdx + 1} / ${state.flashQueue.length} · 点击卡片或按空格翻转</div>
      <div class="fc-face" id="fcFace" tabindex="0">
        <div class="fc-word">${esc(card.w)}</div>
        ${card.ipa ? `<div class="ipa" style="color:var(--ink-muted);font-family:var(--font-ipa)">${esc(card.ipa)}</div>` : ""}
        ${
          state.flashFlipped
            ? `<div class="fc-back">
                <p style="margin:0 0 6px;font-weight:500">${esc(card.gloss)}</p>
                ${card.morph ? `<p style="margin:0 0 4px;font-size:13px;color:var(--teal)">构词：${esc(card.morph)}</p>` : ""}
                ${card.family ? `<p style="margin:0 0 4px;font-size:13px;color:var(--ink-secondary)">词族：${esc(card.family)}</p>` : ""}
                ${card.example ? `<p style="margin:6px 0 0;font-size:12.5px;color:var(--ink-muted)">${esc(card.example)}</p>` : ""}
              </div>`
            : `<p style="margin:12px 0 0;font-size:12.5px;color:var(--ink-muted)">先回忆词根与词义，再点击翻面</p>`
        }
      </div>
      <div class="fc-controls">
        <button type="button" class="ghost-btn" id="fcSpeak"><i data-lucide="volume-2"></i>朗读</button>
        ${
          state.flashFlipped
            ? `<button type="button" class="ghost-btn" data-rate="new">重来</button>
               <button type="button" class="ghost-btn" data-rate="learning">模糊</button>
               <button type="button" class="primary-btn" data-rate="mastered">认识 ✓</button>`
            : `<button type="button" class="primary-btn" id="fcFlip">显示答案</button>`
        }
        <button type="button" class="ghost-btn" id="fcClose">结束</button>
      </div>`;
    refreshIcons();
    const flip = () => {
      state.flashFlipped = !state.flashFlipped;
      renderFlashcard();
    };
    $("#fcFace").addEventListener("click", flip);
    $("#fcFlip")?.addEventListener("click", flip);
    $("#fcSpeak").addEventListener("click", () => speakFallback("us", card.w));
    $("#fcClose").addEventListener("click", () => (panel.hidden = true));
    $$("[data-rate]", panel).forEach((b) =>
      b.addEventListener("click", () => {
        const rate = b.dataset.rate;
        if (state.wordbook[card.w.toLowerCase()]) {
          state.wordbook[card.w.toLowerCase()].status = rate;
          saveJSON("wf.wordbook.v1", state.wordbook);
          renderWordbook();
        }
        if (rate === "new") state.flashQueue.push(card);
        state.flashIdx++;
        state.flashFlipped = false;
        renderFlashcard();
      }),
    );
  }

  function exportAnkiTSV() {
    const items = Object.values(state.wordbook);
    if (!items.length) {
      toast("生词本为空，先收藏几个单词");
      return;
    }
    const clean = (s) => String(s || "").replace(/[\t\r\n]+/g, " ").trim();
    const lines = items.map((it) =>
      [clean(it.w), clean(it.gloss), clean(it.ipa), clean(it.morph), clean(it.family), clean(it.example)].join("\t"),
    );
    downloadFile("WordFamily-Anki.tsv", lines.join("\n"), "text/tab-separated-values;charset=utf-8");
    toast(`已导出 ${items.length} 张 Anki 卡片（TSV）`);
  }

  function downloadFile(filename, content, mime) {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  /* ==================== VIEW SWITCHING ==================== */
  // Reuse a single form so keyboard navigation and autocomplete work in both places.
  function positionSearch() {
    const form = $("#searchForm");
    const tree = state.view === "tree";
    const landing = (tree || state.view === "lookup") && $("#entryStage").hidden;
    $("#lookupWelcome").hidden = !landing;
    if (landing) {
      if (!form.closest("#searchHero")) $("#searchIdeas").before(form);
      $("#searchLabel").textContent = tree ? "词族图谱" : "英汉词族深度词典";
      $("#searchTitle").textContent = tree ? "从一个词，探索它的词族。" : "看懂一个词，记住一整族。";
      $("#searchDescription").textContent = tree
        ? "输入一个单词，查看它的基础词、派生路径和同族词。"
        : "查单词、变形词和词缀，也可以用中文反查英文。";
      $("#starterRow").hidden = tree;
      $("#treeStarters").hidden = !tree;
      $(".welcome-grid").hidden = tree;
    } else if (!form.closest(".topbar")) {
      $(".topbar-actions").before(form);
    }
    $("#searchSubmit").textContent = tree ? "查词族" : "查询";
    const compact = matchMedia("(max-width: 560px)").matches;
    $("#searchInput").placeholder = landing
      ? (tree ? "输入要查的单词" : compact ? "英文、中文或词缀" : "输入英文、中文或词缀")
      : (compact ? "查词" : "查英文、中文或词缀");
  }

  function syncGraphMode() {
    const full = state.view === "tree";
    $("#entryStage").classList.toggle("tree-mode", full);
    const toggle = $("#graphFull");
    if (!toggle) return;
    toggle.title = full ? "返回词条" : "展开图谱";
    toggle.setAttribute("aria-label", toggle.title);
    toggle.innerHTML = full ? '<i data-lucide="shrink"></i>' : '<i data-lucide="expand"></i>';
    state.tree?.draw();
  }

  function switchView(view) {
    const main = view === "tree" ? "lookup" : view;
    if (main === "lookup" && state.currentEntry) {
      const url = new URL(location.href);
      url.hash = view === "tree" ? "tree" : "";
      history.replaceState(null, "", url);
    }
    state.view = view;
    hideSuggest();
    positionSearch();
    $$(".view").forEach(v => (v.hidden = v.id !== "view-" + main));
    $$(".nav-tab").forEach(t => {
      t.classList.toggle("is-active", t.dataset.view === view);
      if (t.dataset.view === view) t.setAttribute("aria-current", "page");
      else t.removeAttribute("aria-current");
    });
    const title = $(".nav-tab.is-active")?.firstChild.textContent.trim();
    document.title = ((main === "lookup" && state.currentWord) || title || "查词") + " · WordFamily 词族词典";
    if (view === "lookup" && $("#entryStage").hidden) document.title = "WordFamily · 英汉词族深度词典";
    if (view === "morphemes") renderMorphemeView();
    if (view === "wordbook") renderWordbook();
    if (main === "lookup") syncGraphMode();
    refreshIcons();
    window.scrollTo(0, 0);
  }

  /* ==================== BOOT ==================== */
  async function boot() {
    state.ready = initDataLayer();
    state.ready.then(() => {
      $("#collectionStats").textContent = (state.mode === "demo" ? "演示词库" : "开放核心词库") +
        " · " + state.stats.entries.toLocaleString() + " 词头 · " + state.stats.morphemes + " 个语素";
      if (state.view === "morphemes") renderMorphemeView();
    });
    updateWordbookBadge();
    renderRecentChips();
    refreshIcons();

    // Navigation
    $$("[data-view]").forEach((el) =>
      el.addEventListener("click", (ev) => {
        ev.preventDefault();
        const view = el.dataset.view;
        if (view === "lookup" || (view === "tree" && !state.currentEntry)) {
          showSearch(view);
        } else {
          switchView(view);
        }
      }),
    );

    // Theme toggle
    $("#themeToggle").addEventListener("click", () => applyTheme(isDark() ? "light" : "dark"));
    matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
      if (!document.documentElement.hasAttribute("data-theme")) applyTheme();
    });

    // Downloads modal
    const openDl = () => ($("#downloadModal").hidden = false);
    const closeDl = () => ($("#downloadModal").hidden = true);
    $("#openDownloads").addEventListener("click", openDl);
    $("#ribbonDownloads").addEventListener("click", openDl);
    $("#closeDownloads").addEventListener("click", closeDl);
    $("#downloadModal").addEventListener("click", (ev) => {
      if (ev.target === $("#downloadModal")) closeDl();
    });

    // Search form & suggestions
    const input = $("#searchInput");
    matchMedia("(max-width: 560px)").addEventListener("change", positionSearch);
    $("#searchForm").addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (!input.value.trim()) return input.focus();
      if (state.suggestIndex >= 0 && state.suggestItems[state.suggestIndex]) {
        const it = state.suggestItems[state.suggestIndex];
        submitLookup(it.target || it.w);
      } else if (/[\u3400-\u9fff]/.test(input.value)) {
        // Chinese queries use the reverse index, not the English entry endpoint.
        const q = input.value;
        hideSuggest();
        const id = state.suggestId;
        apiSuggest(q).then(items => {
          if (q !== input.value || id !== state.suggestId) return;
          if (items.length) submitLookup(items[0].target || items[0].w);
          else toast("没有匹配的中文释义");
        });
      } else {
        submitLookup(input.value);
      }
    });
    const promptSearch = () => {
      hideSuggest();
      if (input.value.trim()) state.suggestTimer = setTimeout(() => showSuggestions(input.value), 120);
    };
    input.addEventListener("input", promptSearch);
    input.addEventListener("focus", () => {
      input.select();
      if (!input.value.trim()) promptSearch();
    });
    $("#searchForm").addEventListener("focusout", ev => {
      if (ev.relatedTarget && !$("#searchForm").contains(ev.relatedTarget)) hideSuggest();
    });
    input.addEventListener("keydown", (ev) => {
      const list = $("#suggestList");
      if (list.hidden) return;
      if (ev.key === "ArrowDown") {
        ev.preventDefault();
        state.suggestIndex = Math.min(state.suggestItems.length - 1, state.suggestIndex + 1);
      } else if (ev.key === "ArrowUp") {
        ev.preventDefault();
        state.suggestIndex = Math.max(-1, state.suggestIndex - 1);
      } else if (ev.key === "Escape") {
        ev.stopPropagation();
        hideSuggest();
        return;
      } else return;
      input.removeAttribute("aria-activedescendant");
      $$(".suggest-item", list).forEach((el, i) => {
        el.classList.toggle("is-selected", i === state.suggestIndex);
        el.setAttribute("aria-selected", i === state.suggestIndex);
        if (i === state.suggestIndex) {
          input.setAttribute("aria-activedescendant", el.id);
          el.scrollIntoView({ block: "nearest" });
        }
      });
    });
    document.addEventListener("click", (ev) => {
      if (!ev.target.closest("#searchForm")) hideSuggest();
    });

    // Keyboard shortcuts (⌘K / Ctrl+K / / / Esc)
    document.addEventListener("keydown", (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        input.focus();
        input.select();
      } else if (ev.key === "Escape") {
        if (!$("#downloadModal").hidden) return closeDl();
        if (document.activeElement === input || !$("#suggestList").hidden) {
          hideSuggest();
          input.blur();
        }
        else if (state.view === "tree") {
          if ($("#entryStage").hidden) showSearch();
          else switchView("lookup");
        }
      } else if (ev.key === " " && state.view === "wordbook" && !$("#flashcardPanel").hidden && !["INPUT", "TEXTAREA", "BUTTON"].includes(document.activeElement?.tagName)) {
        ev.preventDefault();
        state.flashFlipped = !state.flashFlipped;
        renderFlashcard();
      }
    });

    // Starter chips
    bindLookupChips($("#starterRow"));
    bindLookupChips($("#treeStarters"));

    // Morpheme search
    $("#morphemeSearch").addEventListener("input", filterAndRenderMorphemeGrid);
    $("#view-morphemes").addEventListener("click", ev => {
      const btn = ev.target.closest("[data-part]");
      if (!btn) return;
      selectMorpheme(btn.dataset.part);
      if (btn.classList.contains("m-card") || matchMedia("(max-width: 760px)").matches) {
        $("#morphemeDetail").scrollIntoView({ block: "nearest" });
      }
    });

    // Reader controls
    $$("[data-sample]").forEach((b) =>
      b.addEventListener("click", () => {
        $("#readerInput").value = READER_SAMPLES[b.dataset.sample] || "";
        analyzeReaderText();
      }),
    );
    $("#analyzeBtn").addEventListener("click", analyzeReaderText);
    $("#clearReaderBtn").addEventListener("click", () => {
      $("#readerInput").value = "";
      $("#readerOutput").hidden = true;
      $("#readerInspector").innerHTML = '<div class="inspector-empty">选择英文单词，查看构词拆解与释义。</div>';
      $("#readerStats").textContent = "";
    });

    // Wordbook controls
    $$("[data-wb]", $("#wordbookFilters")).forEach((b) =>
      b.addEventListener("click", () => {
        state.wbFilter = b.dataset.wb;
        renderWordbook();
      }),
    );
    $("#startFlashcardsBtn").addEventListener("click", startFlashcards);
    $("#exportAnkiBtn").addEventListener("click", exportAnkiTSV);
    $("#exportJsonBtn").addEventListener("click", () => {
      downloadFile(
        "WordFamily-wordbook.json",
        JSON.stringify({ wordbook: state.wordbook, history: state.history }, null, 2),
        "application/json",
      );
    });
    $("#importJsonInput").addEventListener("change", async (ev) => {
      const file = ev.target.files?.[0];
      if (!file) return;
      try {
        const parsed = JSON.parse(await file.text());
        if (parsed.wordbook && typeof parsed.wordbook === "object") {
          state.wordbook = { ...state.wordbook, ...parsed.wordbook };
          saveJSON("wf.wordbook.v1", state.wordbook);
          updateWordbookBadge();
          renderWordbook();
          toast("生词本已合并导入");
        }
      } catch {
        toast("JSON 文件格式无效");
      }
      ev.target.value = "";
    });

    function openLocation() {
      const word = new URLSearchParams(location.search).get("w")?.trim();
      const view = location.hash === "#tree" ? "tree" : "lookup";
      if (word) lookupWord(word, { initial: true, view });
      else showSearch(view);
    }
    window.addEventListener("popstate", openLocation);
    openLocation();
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
