/* WordFamily Web App (wordfamily.encold.net)
 * Supports Live Cloudflare D1 Worker API (/api/dict/*) with seamless fallback to pure-open demo-data.js.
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
    graphLayout: "breadthfirst",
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
    if (savedTheme) applyTheme(savedTheme);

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
          } catch {}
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
      `离线演示词库 · ${state.stats.entries} 个精选词条 & ${state.stats.morphemes} 个语素（纯开源子集，完整 25 万词 D1 后端接入后自动切换）`;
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

    if (!isZh && demo.aliases?.[ql]) {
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
      const res = await fetch(`/api/dict/entry?w=${encodeURIComponent(clean)}`);
      if (res.ok) return { ok: true, entry: await res.json() };
      const err = await res.json().catch(() => ({}));
      return { ok: false, suggestions: err.suggestions || [] };
    }
    const demo = window.WF_DEMO;
    const wl = clean.toLowerCase();
    if (demo?.entries?.[wl]) return { ok: true, entry: demo.entries[wl] };
    if (demo?.aliases?.[wl] && demo.entries[demo.aliases[wl]]) {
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

  async function enrichPapersClient(word) {
    const items = [];
    try {
      const u = `https://www.ebi.ac.uk/europepmc/webservices/rest/search?query=${encodeURIComponent(`"${word}"`)}&resultType=core&pageSize=4&format=json`;
      const r = await fetchWithTimeout(u, 7500);
      const d = await r.json();
      for (const p of d?.resultList?.result || []) {
        const abs = String(p.abstractText || "").replace(/<[^>]+>/g, " ").replace(/\s+/g, " ").trim();
        const snippet = extractSnippet(abs, word);
        const doi = p.doi || "";
        items.push({
          title: p.title || "",
          snippet,
          journal: p.journalTitle || p.journalInfo?.journal?.title || "",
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
          const doi = (p.doi || "").replace(/^https:\/\/doi\.org\//i, "");
          if (doi && items.some((x) => x.doi === doi)) continue;
          items.push({
            title: p.title || "",
            snippet: "",
            journal: p.primary_location?.source?.display_name || "",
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
    if (!text) return "";
    const low = text.toLowerCase();
    const wl = word.toLowerCase();
    const idx = low.indexOf(wl);
    if (idx < 0) return text.slice(0, 200) + (text.length > 200 ? "…" : "");
    const start = Math.max(0, idx - 85);
    const end = Math.min(text.length, idx + word.length + 125);
    return (start > 0 ? "…" : "") + text.slice(start, end) + (end < text.length ? "…" : "");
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

  /* ==================== CYTOSCAPE GRAPH ==================== */
  function renderGraph(entry) {
    const container = $("#cyCanvas");
    if (!container) return;
    if (state.cy) {
      state.cy.destroy();
      state.cy = null;
    }
    const g = entry.family?.graph;
    if (!g?.nodes?.length || typeof window.cytoscape !== "function") {
      container.innerHTML = '<div class="empty-state">该词暂无可扩展的派生关系图</div>';
      return;
    }

    const elements = [
      ...g.nodes.map((n) => ({
        data: {
          id: n.id,
          label: n.label,
          role: n.role,
          gloss: n.gloss || "",
        },
      })),
      ...g.edges
        .filter((e) => e.source !== e.target)
        .map((e, i) => ({
          data: {
            id: `e${i}`,
            source: e.source,
            target: e.target,
            affix: e.affix || "",
          },
        })),
    ];

    const isWide = g.nodes.length > 9;
    const layoutName = isWide && !state.userPickedLayout ? "cose" : state.graphLayout;
    state.graphLayout = layoutName;
    $$("[data-layout]", $("#graphCard")).forEach((b) =>
      b.classList.toggle("is-active", b.dataset.layout === layoutName),
    );

    state.cy = window.cytoscape({
      container,
      elements,
      minZoom: 0.25,
      maxZoom: 2.2,
      wheelSensitivity: 0.22,
      layout: { name: "preset" },
    });
    styleCytoscape();
    const layout = state.cy.layout(getGraphLayout(layoutName, g.nodes.length));
    layout.one("layoutstop", () => {
      state.cy?.resize();
      state.cy?.fit(undefined, 20);
    });
    layout.run();

    state.cy.on("tap", "node", (ev) => {
      const target = ev.target.data("id");
      if (target && target !== state.currentWord) {
        lookupWord(target);
      }
    });
    state.cy.on("mouseover", "node", () => (container.style.cursor = "pointer"));
    state.cy.on("mouseout", "node", () => (container.style.cursor = "default"));
  }

  function getGraphLayout(name, nodeCount = 8) {
    if (name === "cose") {
      return {
        name: "cose",
        animate: false,
        nodeDimensionsIncludeLabels: true,
        idealEdgeLength: 105,
        nodeRepulsion: 28000,
        nodeOverlap: 32,
        componentSpacing: 60,
        gravity: 0.3,
        numIter: 1000,
        padding: 20,
      };
    }
    return {
      name: "breadthfirst",
      directed: true,
      circle: nodeCount > 9,
      nodeDimensionsIncludeLabels: true,
      spacingFactor: nodeCount > 9 ? 1.1 : 1.25,
      padding: 22,
      avoidOverlap: true,
      animate: false,
    };
  }

  function styleCytoscape() {
    if (!state.cy) return;
    const ink = cssVar("--ink");
    const bg = cssVar("--surface");
    const teal = cssVar("--teal");
    const blue = cssVar("--blue");
    const amber = cssVar("--amber");
    const muted = cssVar("--ink-muted");
    const line = cssVar("--border-strong");
    const dark = isDark();

    state.cy
      .style()
      .clear()
      .selector("node")
      .style({
        label: "data(label)",
        "font-family": "-apple-system, BlinkMacSystemFont, PingFang SC, sans-serif",
        "font-size": 11.5,
        "font-weight": 500,
        color: ink,
        "text-valign": "center",
        "text-halign": "center",
        "background-color": bg,
        "border-width": 1.6,
        "border-color": line,
        shape: "round-rectangle",
        padding: "7px",
        width: "label",
        height: "label",
      })
      .selector('node[role="ancestor"]')
      .style({
        "border-color": teal,
        "background-color": dark ? "#143533" : "#e6f5f2",
        color: dark ? "#ccfbf1" : "#115e59",
        "font-weight": 600,
      })
      .selector('node[role="child"]')
      .style({
        "border-color": amber,
        "background-color": dark ? "#3b2c12" : "#fef4e6",
        color: dark ? "#fde68a" : "#92400e",
      })
      .selector('node[role="current"]')
      .style({
        "border-color": dark ? "#93c5fd" : "#1d4ed8",
        "border-width": 2.4,
        "background-color": dark ? "#2563eb" : "#1d4ed8",
        color: "#ffffff",
        "font-weight": 700,
        "font-size": 12.5,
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
        "font-size": 9.5,
        color: muted,
        "text-background-color": cssVar("--surface-alt"),
        "text-background-opacity": 0.9,
        "text-background-padding": "2px",
      })
      .update();
  }

  /* ==================== ENTRY RENDERING ==================== */
  async function lookupWord(word, pushUrl = true) {
    const clean = word.trim();
    if (!clean) return;
    switchView("lookup");
    hideSuggest();
    $("#searchInput").value = clean;
    $("#lookupWelcome").hidden = true;
    $("#searchHero").classList.add("is-compact");
    const stage = $("#entryStage");
    stage.hidden = false;
    stage.innerHTML = '<div class="card entry-main"><div class="loading-state">正在加载词条与词族关系…</div></div>';

    const res = await apiEntry(clean);
    if (!res.ok) {
      const sugHtml = (res.suggestions || [])
        .map((s) => `<button type="button" class="chip" data-lookup="${esc(s)}">${esc(s)}</button>`)
        .join("");
      stage.innerHTML = `
        <div class="card entry-main" style="grid-column:1/-1">
          <h2 style="margin:0 0 8px;font-family:var(--font-serif)">未在当前词库找到 “${esc(clean)}”</h2>
          <p style="color:var(--ink-secondary);font-size:14px;margin:0 0 12px">
            ${state.mode === "demo" ? "当前为离线演示词库（120+ 精选词），接入完整 D1 后端后将覆盖约 25 万词头。" : "你可以尝试以下相近词或使用上方论文划词查看。"}
          </p>
          <div class="chip-group">${sugHtml || '<span class="muted-meta">无相近建议</span>'}</div>
        </div>`;
      bindLookupChips(stage);
      return;
    }

    const entry = res.entry;
    state.currentWord = entry.headword;
    state.currentEntry = entry;
    state.audioMap = {};
    recordHistory(entry.headword, entry.core?.[0]?.gloss || "");

    if (pushUrl) {
      const u = new URL(location.href);
      u.searchParams.set("w", entry.headword);
      u.hash = "lookup";
      history.replaceState(null, "", u);
    }

    renderEntry(entry);
    // Automatically pre-fetch real MP3 audio silently + load active enrichment tab
    enrichAndWireAudio(entry.headword);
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

  function renderEntry(e) {
    const saved = !!state.wordbook[e.headword.toLowerCase()];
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

    const morphHtml = e.morphemes?.length
      ? `<div class="morph-section">
          <div class="block-title"><span>构词积木拆解（点击查看该语素家族）</span></div>
          <div class="morph-strip">
            ${e.morphemes
              .map((m, i) => {
                const cls = m.part.endsWith("-")
                  ? "prefix"
                  : m.part.startsWith("-")
                    ? "suffix"
                    : "stem";
                return `${i > 0 ? '<span class="morph-plus">+</span>' : ""}
                <button type="button" class="morph-block ${cls}" data-morph-jump="${esc(m.part)}">
                  <span class="morph-part">${esc(m.part)}</span>
                  <span class="morph-meta">${esc(m.kind)}${m.gloss ? ` · ${esc(m.gloss)}` : ""}</span>
                </button>`;
              })
              .join("")}
          </div>
        </div>`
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
          <div class="block-title"><span>深度学习释义</span></div>
          ${e.details
            .map(
              (d) =>
                `<div class="detail-item">${d.pos ? `<span class="pos-pill">${esc(d.pos)}</span>` : ""}<span class="d-gloss">${esc(d.gloss)}</span><span class="d-expl">${esc(d.expl)}</span></div>`,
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

    const examplesHtml = e.examples?.length
      ? `<div class="entry-section">
          <div class="block-title"><span>双语例句</span></div>
          ${e.examples.map((ex) => `<div class="ex-card"><div class="ex-en">${esc(ex.en)}</div><div class="ex-zh">${esc(ex.zh)}</div></div>`).join("")}
        </div>`
      : "";

    const enDefsHtml = e.enDefs?.length
      ? `<div class="entry-section">
          <div class="block-title"><span>英文权威释义与专业定义</span></div>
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

    const notesHtml = e.notes?.length
      ? `<div class="entry-section">${e.notes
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

    const html = `
      <article class="card entry-main">
        ${e.matchedFrom ? `<div class="matched-banner"><i data-lucide="corner-down-right" style="width:13px;height:13px"></i>由屈折形式 <strong>${esc(e.matchedFrom)}</strong> 跳转至原形</div>` : ""}
        <div class="head-row">
          <h1 class="headword">${esc(e.headword)}</h1>
          <div class="entry-actions">
            <button type="button" class="ghost-btn ${saved ? "is-active" : ""}" id="saveWordBtn">
              <i data-lucide="${saved ? "bookmark-check" : "bookmark"}"></i>${saved ? "已收藏" : "收藏生词本"}
            </button>
            <button type="button" class="ghost-btn" id="copyMdBtn" title="复制 Markdown 笔记">
              <i data-lucide="copy"></i>笔记
            </button>
            <button type="button" class="ghost-btn" id="copyLinkBtn" title="复制直达链接">
              <i data-lucide="link"></i>分享
            </button>
          </div>
        </div>
        ${ipaHtml}
        <div class="core-list">${coreHtml || '<div class="core-item">暂无核心释义</div>'}</div>
        ${morphHtml}
        ${lemmaHtml}
        ${famHtml}
        ${formsHtml}
        ${detailsHtml}
        ${extraZhHtml}
        ${examplesHtml}
        ${enDefsHtml}
        ${relSection}
        ${notesHtml}
        ${etyHtml}
        ${footerSources ? `<div class="entry-footer">数据来源：${esc(footerSources)}</div>` : ""}
      </article>

      <aside class="entry-side">
        <div class="card graph-card" id="graphCard">
          <div class="block-title">
            <span>交互式词族关系图</span>
            <div class="graph-toolbar">
              <button type="button" class="graph-btn ${state.graphLayout === "breadthfirst" ? "is-active" : ""}" data-layout="breadthfirst">层级树</button>
              <button type="button" class="graph-btn ${state.graphLayout === "cose" ? "is-active" : ""}" data-layout="cose">力导图</button>
              <button type="button" class="graph-btn" id="graphZoomIn" title="放大">+</button>
              <button type="button" class="graph-btn" id="graphZoomOut" title="缩小">−</button>
              <button type="button" class="graph-btn" id="graphFit" title="居中">适应</button>
              <button type="button" class="graph-btn" id="graphFull" title="全屏">全屏</button>
            </div>
          </div>
          <div id="cyCanvas" class="cy-canvas" aria-label="交互式词族图谱"></div>
          <div class="graph-legend">
            <span><i class="legend-dot current"></i>当前词</span>
            <span><i class="legend-dot ancestor"></i>基础/祖先</span>
            <span><i class="legend-dot child"></i>直接派生</span>
            <span><i class="legend-dot peer"></i>同族词</span>
            <span>· 点击节点跳转</span>
          </div>
        </div>

        <div class="card enrich-card">
          <div class="block-title"><span>免费外部实时增强</span></div>
          <div class="enrich-tabs" role="tablist">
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
          <div id="enrichBody" class="enrich-body"></div>
        </div>
      </aside>`;

    $("#entryStage").innerHTML = html;
    refreshIcons();
    bindLookupChips($("#entryStage"));

    // Audio buttons
    $$(".audio-btn", $("#entryStage")).forEach((btn) =>
      btn.addEventListener("click", () => playAudio(btn.dataset.region, e.headword)),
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
          switchView("morphemes");
          selectMorpheme(m.part);
        } else {
          lookupWord(part);
        }
      }),
    );

    // Graph controls
    if (hasGraph) {
      requestAnimationFrame(() => renderGraph(e));
    } else {
      $("#cyCanvas").innerHTML = '<div class="empty-state">该词暂无可扩展的派生关系图</div>';
    }
    $$("[data-layout]", $("#graphCard")).forEach((btn) =>
      btn.addEventListener("click", () => {
        state.userPickedLayout = true;
        state.graphLayout = btn.dataset.layout;
        $$("[data-layout]", $("#graphCard")).forEach((b) => b.classList.toggle("is-active", b === btn));
        if (state.cy) {
          const layout = state.cy.layout(getGraphLayout(state.graphLayout, state.cy.nodes().length));
          layout.one("layoutstop", () => {
            state.cy?.resize();
            state.cy?.fit(undefined, 20);
          });
          layout.run();
        }
      }),
    );
    $("#graphZoomIn")?.addEventListener("click", () => state.cy?.zoom(state.cy.zoom() * 1.25));
    $("#graphZoomOut")?.addEventListener("click", () => state.cy?.zoom(state.cy.zoom() * 0.8));
    $("#graphFit")?.addEventListener("click", () => state.cy?.fit(undefined, 24));
    $("#graphFull")?.addEventListener("click", () => {
      const card = $("#graphCard");
      const full = card.classList.toggle("is-fullscreen");
      $("#graphFull").textContent = full ? "退出" : "全屏";
      setTimeout(() => {
        state.cy?.resize();
        state.cy?.fit(undefined, 28);
      }, 60);
    });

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
      btn.addEventListener("click", () => lookupWord(btn.dataset.lookup)),
    );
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
    clearTimeout(state.suggestTimer);
    state.suggestTimer = null;
    $("#suggestList").hidden = true;
    $("#searchInput").setAttribute("aria-expanded", "false");
    state.suggestIndex = -1;
  }

  async function showSuggestions(q) {
    const items = await apiSuggest(q);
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
      <button type="button" class="suggest-item" role="option" data-idx="${i}">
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
      btn.addEventListener("mousedown", (ev) => {
        ev.preventDefault();
        const item = state.suggestItems[Number(btn.dataset.idx)];
        if (item) lookupWord(item.target || item.w);
      }),
    );
  }

  /* ==================== MORPHEME EXPLORER ==================== */
  function renderMorphemeView() {
    const cats = ["all", ...new Set(state.morphemes.map((m) => m.category))];
    const catWrap = $("#morphemeCats");
    catWrap.innerHTML = cats
      .map(
        (c) =>
          `<button type="button" class="seg-btn ${state.activeMorphemeCat === c ? "is-active" : ""}" data-cat="${esc(c)}">${c === "all" ? `全部 (${state.morphemes.length})` : esc(c)}</button>`,
      )
      .join("");
    $$(".seg-btn", catWrap).forEach((b) =>
      b.addEventListener("click", () => {
        state.activeMorphemeCat = b.dataset.cat;
        renderMorphemeView();
      }),
    );
    filterAndRenderMorphemeGrid();
  }

  function filterAndRenderMorphemeGrid() {
    const q = ($("#morphemeSearch").value || "").trim().toLowerCase();
    const list = state.morphemes.filter((m) => {
      if (state.activeMorphemeCat !== "all" && m.category !== state.activeMorphemeCat) return false;
      if (!q) return true;
      return (
        m.part.toLowerCase().includes(q) ||
        m.gloss.toLowerCase().includes(q) ||
        (m.examples || []).some((ex) => ex.toLowerCase().includes(q))
      );
    });
    const grid = $("#morphemeGrid");
    if (!list.length) {
      grid.innerHTML = '<div class="empty-state" style="grid-column:1/-1">没有匹配的词根或词缀</div>';
      return;
    }
    grid.innerHTML = list
      .map(
        (m) => `<button type="button" class="m-card ${state.activeMorpheme === m.part ? "is-active" : ""}" data-part="${esc(m.part)}">
        <span class="m-part">${esc(m.part)}</span>
        <span class="m-gloss">${esc(m.gloss)}</span>
        <span class="m-count">${esc(m.kind)} · ${m.count || 0} 个派生词</span>
      </button>`,
      )
      .join("");
    $$(".m-card", grid).forEach((btn) =>
      btn.addEventListener("click", () => selectMorpheme(btn.dataset.part)),
    );
  }

  async function selectMorpheme(part) {
    state.activeMorpheme = part;
    $$(".m-card", $("#morphemeGrid")).forEach((b) => b.classList.toggle("is-active", b.dataset.part === part));
    const detail = $("#morphemeDetail");
    detail.hidden = false;
    let m = state.morphemes.find((x) => x.part === part);
    let members = m?.members || [];
    if (state.mode === "live") {
      detail.innerHTML = '<div class="loading-state">正在加载成员词…</div>';
      try {
        const r = await fetchWithTimeout(`/api/dict/morpheme?m=${encodeURIComponent(part)}&limit=60`, 4000);
        const d = await r.json();
        m = { ...m, ...d };
        members = d.members || [];
      } catch {}
    }
    if (!m) return;
    detail.innerHTML = `
      <span class="eyebrow">${esc(m.category)}</span>
      <h3>${esc(m.part)}</h3>
      <p style="margin:0 0 12px;color:var(--ink-secondary)">${esc(m.gloss)}</p>
      <div class="block-title"><span>典型与派生词</span></div>
      <div class="chip-group">
        ${(members.length ? members.map((x) => x.w) : m.examples || [])
          .map((w) => `<button type="button" class="chip" data-lookup="${esc(w)}">${esc(w)}</button>`)
          .join("")}
      </div>
      <div style="margin-top:14px">
        <button type="button" class="primary-btn" data-lookup="${esc(m.part)}">查看词典词条 →</button>
      </div>`;
    bindLookupChips(detail);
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
        const matchKey = vocab[tl] ? tl : aliases[tl] || null;
        if (matchKey) {
          hitCount++;
          seenHits.add(matchKey);
          return `<button type="button" class="rw-token" data-rw="${esc(matchKey)}" data-orig="${esc(tok)}">${esc(tok)}</button>`;
        }
        return esc(tok);
      })
      .join("");

    const out = $("#readerOutput");
    out.innerHTML = html.replace(/\n/g, "<br>");
    out.hidden = false;
    $("#readerStats").textContent = `命中 ${hitCount} 处 · ${seenHits.size} 个独立词条（点击高亮词速查）`;

    $$(".rw-token", out).forEach((btn) =>
      btn.addEventListener("click", async () => {
        $$(".rw-token", out).forEach((b) => b.classList.remove("is-active"));
        btn.classList.add("is-active");
        const res = await apiEntry(btn.dataset.rw);
        const insp = $("#readerInspector");
        if (!res.ok) return;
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
            <button type="button" class="ghost-btn" id="readerSaveBtn">收藏</button>
          </div>`;
        bindLookupChips(insp);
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
    if (state.wordbook[key]) {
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
    const btn = $("#saveWordBtn");
    if (btn && state.currentWord?.toLowerCase() === key) {
      const saved = !!state.wordbook[key];
      btn.classList.toggle("is-active", saved);
      btn.innerHTML = `<i data-lucide="${saved ? "bookmark-check" : "bookmark"}"></i>${saved ? "已收藏" : "收藏生词本"}`;
      refreshIcons();
    }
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
        '<div class="empty-state" style="grid-column:1/-1">这里还没有单词。查词后点击「收藏生词本」即可开始积累并导出 Anki 卡片。</div>';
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
  function switchView(view) {
    $$(".view").forEach((v) => (v.hidden = v.id !== `view-${view}`));
    $$(".nav-tab").forEach((t) => t.classList.toggle("is-active", t.dataset.view === view));
    if (view === "morphemes") renderMorphemeView();
    if (view === "wordbook") renderWordbook();
    refreshIcons();
  }

  /* ==================== BOOT ==================== */
  async function boot() {
    await initDataLayer();
    updateWordbookBadge();
    renderRecentChips();
    refreshIcons();

    // Navigation
    $$("[data-view]").forEach((el) =>
      el.addEventListener("click", (ev) => {
        if (el.tagName === "A") ev.preventDefault();
        switchView(el.dataset.view);
      }),
    );

    // Theme toggle
    $("#themeToggle").addEventListener("click", () => applyTheme(isDark() ? "light" : "dark"));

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
    $("#searchForm").addEventListener("submit", (ev) => {
      ev.preventDefault();
      if (state.suggestIndex >= 0 && state.suggestItems[state.suggestIndex]) {
        const it = state.suggestItems[state.suggestIndex];
        lookupWord(it.target || it.w);
      } else {
        lookupWord(input.value);
      }
    });
    input.addEventListener("input", () => {
      clearTimeout(state.suggestTimer);
      state.suggestTimer = setTimeout(() => showSuggestions(input.value), 120);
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
        hideSuggest();
        return;
      } else return;
      $$(".suggest-item", list).forEach((el, i) => el.classList.toggle("is-selected", i === state.suggestIndex));
    });
    document.addEventListener("click", (ev) => {
      if (!ev.target.closest("#searchForm")) hideSuggest();
    });

    // Keyboard shortcuts (⌘K / Ctrl+K / / / Esc)
    document.addEventListener("keydown", (ev) => {
      if ((ev.metaKey || ev.ctrlKey) && ev.key.toLowerCase() === "k") {
        ev.preventDefault();
        switchView("lookup");
        input.focus();
        input.select();
      } else if (ev.key === "Escape") {
        closeDl();
        $("#graphCard")?.classList.remove("is-fullscreen");
      } else if (ev.key === " " && !$("#flashcardPanel").hidden && !["INPUT", "TEXTAREA", "BUTTON"].includes(document.activeElement?.tagName)) {
        ev.preventDefault();
        state.flashFlipped = !state.flashFlipped;
        renderFlashcard();
      }
    });

    // Starter chips
    bindLookupChips($("#starterRow"));

    // Morpheme search
    $("#morphemeSearch").addEventListener("input", filterAndRenderMorphemeGrid);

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

    // Deep-link initial query (?w=...)
    const qWord = new URLSearchParams(location.search).get("w");
    if (qWord) lookupWord(qWord, false);
  }

  document.addEventListener("DOMContentLoaded", boot);
})();
