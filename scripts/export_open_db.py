#!/usr/bin/env python3
"""Build the open/core D1 import, development seed and verified offline input.

Run python3 scripts/export_open_db.py --profile open --tier core after prepare.py.
Only read a completed, checkpointed input. Never import ingest.py (it opens a
writable mixed database). No entries.*, heads, roots or mixed alias views.
"""
import argparse
import datetime
import itertools
import json
import re
import sqlite3
import tempfile
import zipfile
from collections import defaultdict
from contextlib import closing, contextmanager
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
D1 = ROOT / "web/d1"
DIST = ROOT / "dist-open"
NAME = "WordFamily-open-core"
OPEN_DB = DIST / (NAME + ".sqlite")
SOURCE_DB = ROOT / "data/database/WordFamily.sqlite"
ALLOWED = frozenset("OD EN ZH WT MN WN NA NC GO SO WF".split())
REPO = "https://github.com/Ecold07/WordFamily-Dictionary"
LICENSE = "CC BY-SA 4.0 · https://creativecommons.org/licenses/by-sa/4.0/"
HAN = re.compile(r"[\u3400-\u9fff]")
PRIVATE = re.compile(r"(?i)(?:[/\\](?:users|home)[/\\][^/\\\s]+[/\\]|file://|[/\\]private[/\\]var[/\\]folders[/\\])")
SOURCE_ORDER = "WF OD NA ZH WT GO NC SO WN EN MN".split()
LABELS = {"unknown": "", "noun": "n.", "verb": "v.", "adv": "adv.", "adj": "adj.",
          "n": "n.", "v": "v.", "a": "adj.", "s": "adj.", "r": "adv.",
          "prefix": "前缀", "suffix": "后缀", "name": "专名", "phrase": "短语",
          "pron": "pron.", "prep": "prep.", "conj": "conj.", "intj": "interj."}
RELATIONS = ("synonym", "antonym", "hypernym", "alternative_form")
# Short editorial glosses also used in the native renderer. No fallback to entries.zh.
EDITORIAL = {
    "go": ("v.", "去；前往"), "am": ("v.", "是（be 的第一人称单数现在式）"),
    "a": ("art.", "一个；某一"), "i": ("pron.", "我"),
    "unpredictability": ("n.", "不可预测性"), "unpredictably": ("adv.", "难以预料地"),
    "predictability": ("n.", "可预测性"), "predictable": ("adj.", "可预测的"),
    "unpredictable": ("adj.", "不可预测的"), "prediction": ("n.", "预测；预言"),
    "predictive": ("adj.", "预测性的"), "predictor": ("n.", "预测者；预测变量"),
    "predictably": ("adv.", "可预见地；不出所料"), "gene expression": ("n.", "基因表达"),
    "phosphorylate": ("v.", "使磷酸化"), "phosphorylated": ("", "经过磷酸化的；使发生了磷酸化"),
    "inhibited": ("", "受抑制的；拘谨的"), "children": ("n.", "孩子们"),
    "went": ("v.", "去，前往（go 的过去式）"), "deactivation": ("n.", "失活；停用"),
    "reactivation": ("n.", "重新激活；再活化"), "glyc": ("词根", "糖"),
}
FOCUS = set((ROOT / "tests/words.txt").read_text(encoding="utf-8").split()) | set(EDITORIAL)
FOCUS.update("predict convert conversion converter convertible revert invert inversion run go study child "
             "good well activate active deactivate reactivate color colour inhibit biology biochemistry "
             "express expression convertibility immunology glycemia transcript transcribe chemistry "
             "phosphoryl phosphorylate international internationalize replace depend dependent".split())
FOCUS.update(["gene expression", "ice cream", "cell cycle", "take into account"])
SEED = FOCUS.copy()
PARTS = {}
for line in (ROOT / "data/processed/parts.tsv").read_text(encoding="utf-8").splitlines():
    part, gloss, *examples = line.split()
    PARTS[part] = (gloss, examples)
    FOCUS.update(examples)
FOCUS.update(PARTS)


def require(condition, message):
    if not condition:
        raise ValueError(message)


def readonly(path):
    path = path.resolve(strict=True)
    wal = Path(str(path) + "-wal")
    require(not wal.exists() or not wal.stat().st_size, "Checkpoint the input WAL before exporting")
    db = sqlite3.connect(path.as_uri() + "?mode=ro&immutable=1", uri=True)
    db.execute("PRAGMA query_only=ON")
    return db


def compact(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def check_text(text):
    require(not PRIVATE.search(text), "Personal path in export")
    require("ECDICT" not in text and "MorphoLEX" not in text and "MorphoLex" not in text,
            "Restricted dataset name in export")


def check_sources(value, sources=None):
    """Check *decoded* provenance, including nested src fields; fail closed."""
    if sources is None:
        sources = set(value["sources"])
        require(sources and sources <= ALLOWED, "Invalid source list")
    if isinstance(value, dict):
        if "src" in value:
            require(value["src"] in sources, "Missing or forbidden provenance")
        for item in value.values():
            if isinstance(item, (list, dict)):
                check_sources(item, sources)
    elif isinstance(value, list):
        for item in value:
            if isinstance(item, (list, dict)):
                check_sources(item, sources)


def payload(doc):
    check_sources(doc)
    text = compact(doc)
    # Open lexical material includes e.g. ECG, XML and even the initialism ML.
    # Keep their *meaning* intact while reserving literal source markers in SQL.
    if "EC" in text or "ML" in text:
        text = text.replace("EC", r"\u0045C").replace("ML", r"\u004dL")
        require(json.loads(text) == doc, "Lossy encoding")
    require("EC" not in text and "ML" not in text, "Reserved marker in payload")
    return text


def rows(db, table, fields, sources, where="", args=()):
    """Positive list applied before any grouping, ranking or edge construction."""
    require(set(sources) <= ALLOWED, "Invalid input profile")
    marks = ",".join("?" for _ in sources)
    return db.execute(f"SELECT {fields},src FROM {table} WHERE src IN ({marks}) {where}",
                      (*sources, *args))


def rank_sense(row):
    word, pos, gloss, extra, src = row
    if src == "OD":
        return (1 if extra.endswith('"core"]') else 2 if extra.endswith('"common"]') else 6,
                "狂犬病" in gloss, word != word.lower(),
                {"verb": 0, "noun": 1, "adj": 2, "adv": 3}.get(pos, 4))
    return (0 if src == "WF" else 3 + SOURCE_ORDER.index(src), False, word != word.lower())


def pick_heads(db):
    """Take all mandatory sources, then add ranked open neighbors and common lemmas."""
    primary = {}
    variants = defaultdict(set)
    scores = {}
    mandatory = ("WF", "OD", "NA", "ZH", "WT", "NC", "GO", "SO")
    for w, pos, g, x, src in rows(db, "senses", "w,pos,gloss,extra", mandatory):
        if src in ("ZH", "WT") and not HAN.search(g):
            continue
        key = w.lower()
        variants[key].add(w)
        item = (w, pos, g, x or "", src)
        if key not in primary or rank_sense(item) < rank_sense(primary[key]):
            primary[key] = item
        score = {"WF": 900, "OD": 800, "NA": 700, "ZH": 600, "WT": 550}.get(src, 500)
        scores[key] = max(scores.get(key, 0), score)
    for key, (pos, g) in EDITORIAL.items():
        spelling = "I" if key == "i" else key
        primary[key] = (spelling, pos, g, "", "WF")
        variants[key].add(spelling)
        scores[key] = 900
        variants[key].add(key)
    for key, (g, _) in PARTS.items():
        primary[key] = (key, "语素", g, "", "WF")
        variants[key].add(key)
        scores[key] = 950

    # The mixed frequency column belongs to a restricted source. Use only
    # attested open signals. Do not recursively add every distant descendant.
    candidates = defaultdict(int)
    for base, derived, src in rows(db, "derivations", "base,derived", ("MN", "WF")):
        a, b = base.lower(), derived.lower()
        if b in primary and a not in primary:
            candidates[a] = max(candidates[a], 150)
        if a in primary and b not in primary:
            candidates[b] = max(candidates[b], 55)
    for w, src in rows(db, "pronunciations", "DISTINCT w", ("EN", "ZH", "OD")):
        if w.lower() not in primary:
            candidates[w.lower()] += 70
    for w, src in rows(db, "word_forms", "DISTINCT form", ("OD",)):
        if w.lower() not in primary:
            candidates[w.lower()] += 18
    for w, src in rows(db, "senses", "DISTINCT w", ("WN",)):
        if w.lower() not in primary:
            candidates[w.lower()] += 35
    for w, src in rows(db, "etymologies", "DISTINCT w", ("EN",)):
        if w.lower() in candidates:
            candidates[w.lower()] += 16
    for key in FOCUS - primary.keys():
        candidates[key] = 1000
    available = {}
    for w, src in rows(db, "senses", "w", ("EN", "WN")):
        key = w.lower()
        if key in candidates and (key not in available or w == key):
            available[key] = w
    selected = sorted(available, key=lambda k: (-candidates[k], len(k), k))
    heads = {key: item[0] for key, item in primary.items()}
    for key in selected[:max(0, 245000 - len(heads))]:
        heads[key] = available[key]
        variants[key].add(heads[key])
        scores[key] = min(490, candidates[key] + 180)
    # Keep the chosen Chinese sense, not a frequency or gloss from entries.
    brief = {k: (r[2][:40], r[4]) for k, r in primary.items() if HAN.search(r[2])}
    return heads, variants, scores, brief


def batches(values, size):
    it = iter(values)
    while True:
        batch = list(itertools.islice(it, size))
        if not batch:
            return
        yield batch


def load_batch(db, words):
    result = defaultdict(lambda: defaultdict(list))
    marks = ",".join("?" for _ in words)
    for table, fields, sources in (
        ("senses", "pos,gloss,extra", "WF OD ZH WT NA NC GO SO WN EN"),
        ("pronunciations", "region,ipa", "OD EN ZH"),
        ("examples", "en,zh", "OD ZH"),
        ("etymologies", "body", "WF OD EN"),
        ("collocations", "expression", "OD"),
        ("relations", "related,kind", "WN OD EN"),
        ("notes", "body", "WF OD"),
        ("morphemes", "part,kind,seq", "WF EN"),
    ):
        for row in rows(db, table, "w," + fields, sources.split(), f"AND w IN ({marks}) ORDER BY w,rowid", words):
            result[row[0].lower()][table].append(row)
    return result


def part_kind(part):
    if part.startswith("-"):
        return "后缀", "后缀 · 词性与构词"
    if part in "bio- cyto- hydro- glyco- gluco- lipo- phospho- immuno- histo- neuro- cardio- hemo- hepat(o)- osteo- patho- photo- chemo-".split():
        return "组合形式", "生医与科学词根/组合形式"
    if part.endswith("-"):
        return "前缀", "前缀 · 否定与方向" if part in list(PARTS)[:20] else "前缀 · 程度与时间"
    return "词根", "生医与科学词根/组合形式"


class Core:
    def __init__(self, db, selection, seed=False):
        heads, self.variants, self.scores, self.brief = selection
        self.heads = {k: w for k, w in heads.items() if not seed or k in SEED or k in PARTS}
        self.db = db
        self.chosen = set(self.heads)
        self.up = defaultdict(dict)
        self.down = defaultdict(dict)
        self.members = {p: set(ex) & self.chosen for p, (_, ex) in PARTS.items()}
        self.forms = defaultdict(dict)
        self.lemmas = defaultdict(dict)
        self.aliases = {}
        self.reverse = defaultdict(list)
        self.load_edges()
        self.load_forms()

    def score(self, k):
        tier = self.scores[k]
        if k in FOCUS:
            tier = max(tier, 900)
        return tier * 100 + (2000 if k in FOCUS else 0) + 160 - len(k)

    def order(self, k):
        return -self.score(k), k

    def gloss(self, k, sources):
        if k not in self.brief:
            return ""
        g, src = self.brief[k]
        sources.add(src)
        return re.split("[，,；;]", g)[0][:14]

    def load_edges(self):
        for b, d, affix, src in rows(self.db, "derivations", "base,derived,affix", ("MN", "EN", "WF")):
            a, k = b.lower(), d.lower()
            if k not in self.heads or a == k:
                continue
            if affix in self.members:
                self.members[affix].add(k)
            if a not in self.heads:
                continue
            old = self.up[k].get(a)
            if not old or ("WF", "MN", "EN").index(src) < ("WF", "MN", "EN").index(old[1]):
                self.up[k][a] = self.down[a][k] = (affix, src)

    def load_forms(self):
        for lemma, form, kind, src in rows(self.db, "word_forms", "lemma,form,kind", ("OD", "MN", "EN")):
            key = lemma.lower()
            if key not in self.heads or lemma not in self.variants[key]:
                continue
            fk = form.lower()
            if key == fk or len(form) >= 115 or len(lemma) < 2 or kind == "词形":
                continue
            if kind == "复数" and (key, fk) in {("study", "studied"), ("run", "ran")}:
                continue
            if " " in form and " " not in lemma and kind not in ("比较级", "最高级"):
                continue
            if kind in ("原形关联", "异拼") or form.startswith("-") or form.endswith("-"):
                continue
            item = self.forms[key].setdefault(fk, [form, [], set()])
            if kind not in item[1]:
                item[1].append(kind)
            item[2].add(src)
            if fk in self.heads:
                self.lemmas[fk][key] = item
            if fk not in self.aliases or self.order(key) < self.order(self.aliases[fk]):
                self.aliases[fk] = key

    def inflections(self, key, sources, reverse=False):
        mapping = (self.lemmas if reverse else self.forms).get(key, {})
        result = []
        for k in sorted(mapping, key=lambda v: self.order(v) if v in self.heads else (0, v)):
            form, kinds, src = mapping[k]
            if not reverse and k not in self.heads and self.aliases.get(k, key) != key:
                continue
            sources.update(src)
            item = {"w": self.heads.get(k, form), "kinds": kinds}
            if reverse:
                item["gloss"] = self.gloss(k, sources)
            result.append(item)
            if len(result) == 10:
                break
        return result

    def parents(self, k):
        choices = self.up.get(k, {})
        return sorted(choices, key=lambda a: (k == "unpredictability" and a != "unpredictable",
                                              choices[a][1] != "WF", a not in FOCUS, -len(a), self.order(a)))

    def family(self, key, sources):
        if key not in self.up and key not in self.down:
            return {}
        # Nodes are stored once. Each edge references two zero-based indices.
        # The Worker reconstructs labels, roles, parents, children and peers.
        path = [key]
        for _ in range(6):
            opts = [a for a in self.parents(path[-1]) if a not in path]
            if not opts:
                break
            path.append(opts[0])
        index = {key: 0}
        edges = {}

        def connect(a, b):
            affix, src = self.down[a][b]
            sources.add(src)
            edges[a, b] = [index.setdefault(a, len(index)), index.setdefault(b, len(index)), affix]

        for a, b in zip(path[1:], path):
            connect(a, b)
        for a in self.parents(key)[:3]:
            connect(a, key)
        for b in sorted(self.down.get(key, {}), key=self.order)[:12]:
            connect(key, b)
        limit = 18 if key in FOCUS else 6
        for a in path[1:] + list(index):
            if len(index) >= limit:
                break
            for b in sorted(self.down.get(a, {}), key=self.order):
                if b not in index:
                    connect(a, b)
                    if len(index) >= limit:
                        break
        for b in list(index):
            for a in self.up.get(b, {}):
                if a in index:
                    connect(a, b)
        nodes = [[self.heads[k], self.gloss(k, sources)] for k in index]
        return {"path": [self.heads[k] for k in reversed(path)] if len(path) > 1 else [],
                "graph": {"nodes": nodes, "edges": list(edges.values())}}

    def segments(self, key, data, sources):
        parts = []
        for src in ("WF", "EN"):
            group = {}
            for w, part, kind, seq, s in data["morphemes"]:
                if src == s and w == self.heads[key]:
                    group.setdefault(seq, (part, kind))
            if 2 <= len(group) <= 10:
                parts = [group[i] for i in sorted(group)]
                sources.add(src)
                break
        if not parts and key in self.up:
            base = self.parents(key)[0]
            m, src = self.up[key][base]
            parts = [(self.heads[base], "词干"), (m, part_kind(m)[0])]
            if m.endswith("-"):
                parts.reverse()
            sources.add(src)
        result = []
        for p, kind in parts:
            k = p.lower()
            if k in self.members:
                self.members[k].add(key)
                kind = part_kind(k)[0]
            hint = self.gloss(k, sources)
            if k in PARTS:
                hint = PARTS[k][0]
            result.append({"part": p, "kind": kind, "gloss": hint,
                           "clickable": k in self.heads and k != key})
        return result

    def definitions(self, key, data, doc, sources):
        rich = key in FOCUS and key not in PARTS
        core, extra, english, details = [], defaultdict(list), [], []
        seen = set()
        if key in EDITORIAL or key in PARTS:
            p, g = EDITORIAL.get(key, ("语素", self.brief[key][0]))
            core.append({"pos": p, "gloss": g, "src": "WF"})
            seen.add(g)
            sources.add("WF")
        for w, pos, g, x, src in sorted(data["senses"], key=rank_sense):
            if not g or "====" in g:
                continue
            p = LABELS.get(pos, pos) or ""
            if src in ("NC", "GO", "SO", "WN", "EN"):
                scientific = src in ("NC", "GO", "SO")
                if not scientific and (len(english) >= (3 if rich else 1) or
                                       (core and not rich and src == "EN")):
                    continue
                if g not in seen:
                    english.append({"src": src, "pos": p, "gloss": g, "code": x if scientific else ""})
                    seen.add(g)
                    sources.add(src)
                continue
            if not HAN.search(g):
                continue
            if src == "WT":
                g = " / ".join(dict.fromkeys(v.strip() for v in g.split("/")))
            if src == "OD" and x and len(details) < (4 if rich else 1):
                expl, use, _, prio = json.loads(x)
                if expl and expl != g:
                    details.append({"pos": p, "gloss": g, "expl": expl,
                                    "usage": use if rich else "", "prio": prio or ""})
                    sources.add(src)
            if g in seen:
                continue
            seen.add(g)
            if not core or (len(core) < 3 and src == "OD" and p not in {v["pos"] for v in core}
                            and not any(v["gloss"] in g or g in v["gloss"] for v in core)):
                core.append({"pos": p, "gloss": g, "src": src})
            elif len(extra[src]) < (3 if rich else 1):
                extra[src].append({"pos": p, "gloss": g})
            else:
                continue
            sources.add(src)
        doc.update(core=core, enDefs=english, details=details,
                   extraZh=[{"src": s, "items": items} for s, items in extra.items() if items])
        require(core or english, "Missing open definition for " + key)

    def entry(self, key, data):
        w = self.heads[key]
        rich = key in FOCUS and key not in PARTS
        doc = {"headword": w}
        sources = set()
        self.definitions(key, data, doc, sources)
        ipa = {}
        for _, region, ph, src in sorted(data["pronunciations"],
                                         key=lambda r: (SOURCE_ORDER.index(r[-1]), not r[2].startswith("/"))):
            name = {"英": "uk", "美": "us", "通用": "gen"}.get(region)
            if name and ph and name not in ipa:
                ipa[name] = ph
                sources.add(src)
        doc["ipa"] = ipa
        doc["family"] = self.family(key, sources)
        doc["morphemes"] = self.segments(key, data, sources)
        doc["lemma"] = self.inflections(key, sources, True)
        doc["forms"] = self.inflections(key, sources)
        for _, en, zh, src in data["examples"][:3 if rich else 1]:
            doc.setdefault("examples", []).append({"en": en, "zh": zh, "src": src})
            sources.add(src)
        for _, body, src in sorted(data["etymologies"], key=lambda r: SOURCE_ORDER.index(r[-1])):
            if body.startswith("Etymology tree "):
                body = re.sub(r"^.*?\b(From |Borrowed from |Derived from )", r"\1", body)
            if not body or body.startswith("Etymology tree ") or len(body) > (1200 if rich else 240):
                continue
            doc["etymology"] = {"body": body, "src": src}
            sources.add(src)
            break
        for _, body, src in data["notes"]:
            if src == "WF" or (rich and len(body) <= 350 and not doc.get("notes")):
                doc.setdefault("notes", []).append({"kind": "hint" if src == "WF" else "usage", "body": body})
                sources.add(src)
        for _, term, src in data["collocations"]:
            if term.lower() in self.heads:
                doc.setdefault("collocations", []).append(self.heads[term.lower()])
                sources.add(src)
                if len(doc["collocations"]) == (7 if rich else 3):
                    break
        rels = defaultdict(list)
        for _, term, kind, src in data["relations"]:
            k = term.lower()
            if kind in RELATIONS and k != key and k in self.heads and len(rels[kind]) < (8 if rich else 3):
                if self.heads[k] not in rels[kind]:
                    sources.add(src)
                    rels[kind].append(self.heads[k])
        doc["relations"] = rels
        doc["sources"] = sorted(sources)
        return {k: v for k, v in doc.items() if v}

    def entries(self):
        for keys in batches(sorted(self.heads), 300):
            words = sorted({v for k in keys for v in self.variants[k]})
            group = load_batch(self.db, words)
            for key in keys:
                doc = self.entry(key, group[key])
                glosses = (g for item in doc.get("core", []) for g in item["gloss"].split("；"))
                zh = "；".join(dict.fromkeys(glosses))[:40]
                pos = (doc.get("core") or doc["enDefs"])[0]["pos"]
                for ch in set(HAN.findall(zh)):
                    self.reverse[ch].append(key)
                # Relative rank derives from open evidence, never ECDICT frequency.
                yield (key, self.heads[key], zh, pos, int("family" in doc), int("morphemes" in doc),
                       100000 - self.score(key), payload(doc))

    def alias_rows(self):
        for k, base in sorted(self.aliases.items()):
            _, kinds, src = self.forms[base][k]
            require(src <= ALLOWED, "Invalid alias source")
            yield k, base, self.heads[base], "/".join(kinds)

    def parts(self):
        for part, (gloss, examples) in PARTS.items():
            members = sorted(self.members[part], key=lambda k: (k not in examples, self.order(k)))
            yield (part, *part_kind(part), gloss, len(members), compact([self.heads[k] for k in members[:6]]))

    def member_rows(self):
        for part, members in self.members.items():
            for k in sorted(members):
                score = self.score(k) + (100000 if k in PARTS[part][1] else 0)
                yield (part, k, self.heads[k], self.brief.get(k, ("",))[0],
                       int(k in self.up or k in self.down), score)

    def postings(self):
        # Inverted Chinese index in meta. Bound postings by bytes, not by word
        # count. Names instead of rowids remain valid after VACUUM or re-import.
        for ch, keys in sorted(self.reverse.items()):
            group, size, n = [], 0, 0
            for key in sorted(keys, key=self.order):
                length = len(quote(compact(key)).encode()) + 1
                if size + length > 70000:
                    yield f"zh/{ch}/{n:04d}", compact(group)
                    group, size, n = [], 0, n + 1
                group.append(key)
                size += length
            yield f"zh/{ch}/{n:04d}", compact(group)


def quote(value):
    if isinstance(value, int):
        return str(value)
    require("\x00" not in value, "NUL in text")
    return "'" + value.replace("'", "''") + "'"


def inserts(table, data):
    prefix = f"INSERT OR REPLACE INTO {table} VALUES ".encode()
    batch, size = [], len(prefix)
    for row in data:
        item = ("(" + ",".join(map(quote, row)) + ")").encode()
        if batch and size + len(item) + 2 > 85000:
            yield prefix + b",".join(batch) + b";\n"
            batch, size = [], len(prefix)
        batch.append(item)
        size += len(item) + 1
    if batch:
        yield prefix + b",".join(batch) + b";\n"


def stats(db, date):
    row = db.execute("""SELECT count(*),sum(zh_brief<>''),sum(has_seg),sum(has_family),
                        (SELECT count(*) FROM morpheme_list),(SELECT count(*) FROM aliases_idx)
                        FROM entries_doc""").fetchone()
    numbers = dict(zip("entries chinese segmented family morphemes aliases".split(), row))
    releases = REPO + "/releases"
    return dict(mode="live", profile="open", tier="core", **numbers, updatedAt=date, downloads={
        "releasesUrl": releases, "macosGuide": REPO + "#从零构建与安装",
        **{name: releases + "/latest" for name in ("mdx", "yomitan", "stardict")}})


def append_sql(path, statements):
    with path.open("ab") as out:
        for sql in statements:
            require(len(sql) < 95000, "Oversized D1 statement")
            check_text(sql.decode())
            out.write(sql)


def write_chunks(core, folder, seed):
    # Balance *writes* as well as bytes. A block with all the aliases or one
    # big INSERT SELECT for the entire suggestion table would be too large
    # for the daily Free write budget even though the SQL itself is small.
    keys = sorted(core.heads)
    n = 1 if seed else (len(keys) + 9999) // 10000
    paths = [folder / ("seed.sql" if seed else f"{i+1:04d}.sql") for i in range(n)]
    ranges = [keys[i * len(keys) // n:(i + 1) * len(keys) // n] for i in range(n)]
    owner = {k: i for i, group in enumerate(ranges) for k in group}
    # Estimated rows on a fresh import, counting the table and each index.
    writes = [5 * len(group) for group in ranges]  # entries_doc + suggest_idx
    entries = core.entries()
    for path, group in zip(paths, ranges):
        append_sql(path, inserts("entries_doc", itertools.islice(entries, len(group))))
    require(next(entries, None) is None, "Entry count changed during export")
    append_sql(paths[0], inserts("morpheme_list", core.parts()))
    writes[0] += 2 * len(PARTS)
    for table, records, weight in (("aliases_idx", core.alias_rows(), 2),
                                   ("morpheme_members", core.member_rows(), 3),
                                   ("meta", core.postings(), 2)):
        buckets = [[] for _ in paths]
        for j, row in enumerate(records):
            i = j % n if table == "meta" else owner[row[1]]
            buckets[i].append(row)
            writes[i] += weight
        for path, batch in zip(paths, buckets):
            append_sql(path, inserts(table, batch))
    for path, group in zip(paths, ranges):
        # Materialize suggestions on import instead of serializing glosses twice.
        for part in batches(group, 2000):
            sql = f"""INSERT OR REPLACE INTO suggest_idx
SELECT w_lower,headword,zh_brief,pos_brief,
  CASE WHEN w_lower IN (SELECT part FROM morpheme_list) THEN 'morpheme' ELSE 'word' END,
  has_family,has_seg,100000-freq_rank FROM entries_doc
WHERE w_lower BETWEEN {quote(part[0])} AND {quote(part[-1])};\n"""
            append_sql(path, [sql.encode()])
    writes[-1] += 2  # stats, written only after all the other data
    require(max(writes) < 90000, "Reduce rows per chunk for the D1 Free write budget")
    print("Max estimated writes per fresh chunk", max(writes), flush=True)
    return paths


def verify(db):
    require(db.execute("PRAGMA quick_check").fetchone() == ("ok",), "Invalid SQLite image")
    stored = json.loads(db.execute("SELECT value FROM meta WHERE key='stats'").fetchone()[0])
    require(stats(db, stored["updatedAt"]) == stored, "Incorrect export metadata")
    require(db.execute("SELECT count(*) FROM suggest_idx").fetchone()[0] == stored["entries"], "Suggestion count")
    require(not db.execute("""SELECT 1 FROM aliases_idx a LEFT JOIN entries_doc d ON d.w_lower=a.lemma_lower
                           WHERE d.w_lower IS NULL LIMIT 1""").fetchone(), "Dangling alias")
    require(not db.execute("""SELECT 1 FROM morpheme_list m WHERE member_count !=
                           (SELECT count(*) FROM morpheme_members x WHERE x.part=m.part) LIMIT 1""").fetchone(),
            "Morpheme count")
    for key, raw in db.execute("SELECT w_lower,payload_json FROM entries_doc"):
        require("EC" not in raw and "ML" not in raw, "Reserved marker in payload")
        doc = json.loads(raw)
        require(doc["headword"].lower() == key, "Headword mismatch")
        check_sources(doc)
    return stored


def build(core, out, folder, date, seed=False):
    # Execute the exact SQL being emitted, so even the offline input comes
    # from a successful replay of the same import used by Wrangler.
    schema = (D1 / "schema.sql").read_bytes()
    with closing(sqlite3.connect(out)) as db:
        db.execute("PRAGMA journal_mode=MEMORY")
        db.executescript(schema.decode())
        paths = write_chunks(core, folder, seed)
        for path in paths:
            db.executescript("BEGIN;\n" + path.read_text(encoding="utf-8") + "COMMIT;\n")
        final = next(inserts("meta", [("stats", compact(stats(db, date)))]))
        append_sql(paths[-1], [final])
        with db:
            db.execute(final.decode())
        info = verify(db)
        if seed:
            print("Seed bytes", paths[0].stat().st_size, flush=True)
            require(paths[0].stat().st_size < 500000, "Seed exceeds 500 KB")
        else:
            total = sum(p.stat().st_size for p in paths) + len(schema)
            print("SQL bytes incl. schema", total, "SQLite bytes", Path(out).stat().st_size, flush=True)
            require(150000 <= info["entries"] <= 280000, "Core headword budget exceeded")
            require(all(5000000 <= p.stat().st_size <= 10000000 for p in paths), "Chunk size")
            require(total < 250000000 and Path(out).stat().st_size < 500000000, "D1 size budget exceeded")
        print("seed" if seed else NAME, compact(info), "source/path audit OK", flush=True)
        return paths


# Shared by the three offline formats. They deliberately have no option
# for reading the original database or overriding the permitted source set.
def release_args(description):
    parser = argparse.ArgumentParser(description=description)
    parser.add_argument("--profile", choices=["open"], default="open")
    parser.add_argument("--tier", choices=["core"], default="core")
    return parser.parse_args()


@contextmanager
def offline_input():
    require(OPEN_DB.exists(), "Run scripts/export_open_db.py --profile open --tier core first")
    with closing(readonly(OPEN_DB)) as db:
        info = json.loads(db.execute("SELECT value FROM meta WHERE key='stats'").fetchone()[0])
        require(info["profile"] == "open" and info["tier"] == "core", "Wrong release profile")
        require(info == stats(db, info["updatedAt"]), "Incomplete open database")
        yield db, info


def documents(db):
    for key, raw in db.execute("SELECT w_lower,payload_json FROM entries_doc ORDER BY w_lower"):
        require("EC" not in raw and "ML" not in raw, "Reserved marker in offline input")
        doc = json.loads(raw)
        check_sources(doc)
        require(doc["headword"].lower() == key, "Inconsistent offline headword")
        yield doc


def redirects(db):
    # A genuine entry always takes priority over a form with the same spelling.
    for form, lemma, kind in db.execute("""
        SELECT a.form_lower,d.headword,a.kind FROM aliases_idx a
        JOIN entries_doc d ON d.w_lower=a.lemma_lower
        WHERE NOT EXISTS (SELECT 1 FROM entries_doc x WHERE x.w_lower=a.form_lower)
        ORDER BY a.form_lower"""):
        check_text(form + lemma + kind)
        yield form, lemma, kind


def notices():
    attribution = ["WordFamily 英汉词族深度词典 · open/core", REPO, LICENSE,
                   "已对词条作筛选、合并、简繁转换、编校、构词分析及重排。各来源保留原署名和许可。上游作者未参与或认可本版本。",
                   "Open Dictionary 2.0 部分释义、用法、例句和记忆提示含机器生成内容，可能有误。"]
    included = set()
    for line in (ROOT / "sources/Sources.txt").read_text(encoding="utf-8").splitlines():
        code = line.partition("|")[0]
        if code in ALLOWED:
            attribution.append(line)
            included.add(code)
    require(included == ALLOWED - {"WT"}, "Check upstream attribution manifest")
    attribution.extend([
        "WT | English Wiktionary contributors · 中文翻译字段，与 EN 同源，CC BY-SA 4.0",
        "Wiktionary 贡献记录可在对应词头的页面历史查阅。",
        "https://en.wiktionary.org/wiki/ · https://zh.wiktionary.org/wiki/",
        "https://creativecommons.org/licenses/by/4.0/",
        "https://creativecommons.org/licenses/by-sa/3.0/",
        "https://data.gov.tw/license",
        "词根与词缀的概括义仅供参考。编校参考 MedlinePlus, National Library of Medicine.",
        "https://medlineplus.gov/appendixa.html",
    ])
    notice = ("WordFamily open/core 词典改编内容 · Ecold07 及各上游贡献者\n"
              + LICENSE + "\n转载或改编请保留署名和来源，注明变更，并以相同方式共享。\n"
              "各数据集的原许可和链接见 Sources.txt。\n\n")
    notice += (ROOT / "LICENSE").read_text(encoding="utf-8").partition("\n---")[0]
    sources = "\n".join(attribution) + "\n"
    check_text(sources + notice)
    return {"Sources.txt": sources, "LICENSE.txt": notice}


def archive(folder, files):
    names = notices()
    for name, contents in names.items():
        (folder / name).write_text(contents, encoding="utf-8")
    path = DIST / (NAME + "-" + folder.name + ".zip")
    tmp = path.with_suffix(".zip.part")
    with zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as out:
        for name in [*files, *names]:
            out.write(folder / name, name)
    with zipfile.ZipFile(tmp) as z:
        require(z.testzip() is None, "Damaged archive")
    tmp.replace(path)
    print(path.name, path.stat().st_size, "bytes")


class Link(str):
    """A reference to another exported entry, distinct from ordinary text."""


def display(doc):
    """Yield (label, runs) for plain text, escaped HTML or Yomitan nodes."""
    def joined(words, sep=" · "):
        result = []
        for w in words:
            if result:
                result.append(sep)
            result.append(Link(w))
        return result

    ipa = doc.get("ipa", {})
    if ipa:
        yield "音标", [" · ".join(label + " " + ipa[k] for k, label in
                                (("uk", "英"), ("us", "美"), ("gen", "通用")) if k in ipa)]
    for item in doc.get("core", []):
        yield item["pos"] or "释义", [item["gloss"]]
    for item in doc.get("lemma", []):
        yield "原形", [Link(item["w"]), " " + item["gloss"] + "（" + "/".join(item["kinds"]) + "）"]
    if doc.get("morphemes"):
        parts = []
        for m in doc["morphemes"]:
            if parts:
                parts.append(" + ")
            parts.append(Link(m["part"]) if m["clickable"] else m["part"])
            parts.append("（" + (m["gloss"] or m["kind"]) + "）")
        yield "构词", parts
    if "family" in doc:
        fam = doc["family"]
        path = fam["path"]
        if path:
            yield "派生路径", joined(path, " → ")
        others = [name for name, _ in fam["graph"]["nodes"][1:] if name not in path]
        if others:
            yield "同族词", joined(others)
    if doc.get("forms"):
        yield "词形", [" · ".join(v["w"] + "（" + "/".join(v["kinds"]) + "）" for v in doc["forms"])]
    for item in doc.get("enDefs", []):
        label = " ".join(filter(None, [item["src"], item["pos"], item["code"]]))
        yield label, [item["gloss"]]
    for item in doc.get("extraZh", []):
        yield item["src"], ["；".join((v["pos"] + " " + v["gloss"]).strip() for v in item["items"])]
    for item in doc.get("details", []):
        yield "详解", [item["gloss"] + "　" + item["expl"]]
        if item["usage"]:
            yield "用法", [item["usage"]]
    for item in doc.get("examples", []):
        yield "例句", [item["en"], "　", item["zh"]]
    if doc.get("collocations"):
        yield "短语", joined(doc["collocations"])
    for kind, title in zip(RELATIONS, ("近义", "反义", "上位词", "异拼")):
        related = doc.get("relations", {}).get(kind)
        if related:
            yield title, joined(related)
    for item in doc.get("notes", []):
        yield "提示" if item["kind"] == "hint" else "用法", [item["body"]]
    if doc.get("etymology"):
        yield "词源", [doc["etymology"]["body"]]
    yield "来源", [" · ".join(doc["sources"])]


def main():
    args = release_args(__doc__)
    date = datetime.date.today().isoformat()
    DIST.mkdir(exist_ok=True)
    chunks = D1 / "chunks"
    chunks.mkdir(exist_ok=True)
    with closing(readonly(SOURCE_DB)) as db, tempfile.TemporaryDirectory(dir=DIST) as tmp:
        folder = Path(tmp)
        print("Selecting", args.profile, args.tier, flush=True)
        selected = pick_heads(db)
        print("Selected", len(selected[0]), flush=True)
        seed = build(Core(db, selected, seed=True), ":memory:", folder, date, seed=True)[0]
        image = folder / OPEN_DB.name
        files = build(Core(db, selected), image, folder, date)
        image.replace(OPEN_DB)
        seed.replace(D1 / seed.name)
        for path in files:
            path.replace(chunks / path.name)
        # Only remove stale, numbered files produced by this generator.
        for old in chunks.glob("[0-9][0-9][0-9][0-9].sql"):
            if int(old.stem) > len(files):
                old.unlink()
        print("chunks", len(files), "seed bytes", (D1 / "seed.sql").stat().st_size)


if __name__ == "__main__":
    main()
