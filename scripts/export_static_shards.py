#!/usr/bin/env python3
"""Export the verified pure-open core SQLite image into static sharded JSON
assets for Cloudflare Workers Static Assets (free tier, read-only, <1 ms CPU).

Usage:
  python3 scripts/export_static_shards.py \
    --input dist-open/WordFamily-open-core.sqlite \
    --out web/public/_data
"""
import argparse
import json
import re
import shutil
import sqlite3
import tempfile
from collections import defaultdict
from contextlib import closing
from pathlib import Path

ROOT = Path(__file__).resolve().parents[1]
DEFAULT_INPUT = ROOT / "dist-open/WordFamily-open-core.sqlite"
DEFAULT_OUT = ROOT / "web/public/_data"
ALLOWED = frozenset("OD EN ZH WT MN WN NA NC GO SO WF".split())
HAN = re.compile(r"[\u3400-\u9fff]")
PRIVATE = re.compile(
    r"(?i)(?:[/\\](?:users|home)[/\\][^/\\\s]+[/\\]|file://|[/\\]private[/\\]var[/\\]folders[/\\])"
)
ENTRY_BUCKETS = 2048
ALIAS_BUCKETS = 256
ZH_BUCKETS = 256
HOT_S2_THRESHOLD = 1000
HOT_ZH_THRESHOLD = 500
HOT_ZH_CAP = 1500
MAX_FILES = 15000
MAX_FILE_BYTES = 500_000


def require(cond, msg):
    if not cond:
        raise ValueError(msg)


def fnv1a32(s: str) -> int:
    h = 0x811C9DC5
    for b in s.encode("utf-8"):
        h = ((h ^ b) * 0x01000193) & 0xFFFFFFFF
    return h


def hex_utf8(s: str) -> str:
    return s.encode("utf-8").hex()


def compact(value) -> str:
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def check_text(text: str):
    require(not PRIVATE.search(text), "Personal path detected in shard export")
    require(
        "ECDICT" not in text and "MorphoLEX" not in text and "MorphoLex" not in text,
        "Restricted dataset name detected in shard export",
    )
    require("含机器生成内容" not in text, "Forbidden UI suffix detected in shard export")


def check_sources(value, sources=None):
    if sources is None:
        sources = set(value["sources"])
        require(sources and sources <= ALLOWED, f"Invalid source list: {sources}")
    if isinstance(value, dict):
        if "src" in value:
            require(value["src"] in sources, f"Invalid nested src: {value['src']}")
        for item in value.values():
            if isinstance(item, (list, dict)):
                check_sources(item, sources)
    elif isinstance(value, list):
        for item in value:
            if isinstance(item, (list, dict)):
                check_sources(item, sources)


def readonly(path: Path) -> sqlite3.Connection:
    resolved = path.resolve(strict=True)
    wal = Path(str(resolved) + "-wal")
    require(not wal.exists() or not wal.stat().st_size, "Checkpoint input WAL before sharding")
    db = sqlite3.connect(resolved.as_uri() + "?mode=ro&immutable=1", uri=True)
    db.execute("PRAGMA query_only=ON")
    return db


def write_file(base: Path, rel: str, text: str, stats: dict):
    check_text(text)
    data = text.encode("utf-8")
    size = len(data)
    require(
        size < MAX_FILE_BYTES,
        f"Shard {rel} exceeds max bytes: {size} >= {MAX_FILE_BYTES}",
    )
    dest = base / rel
    dest.parent.mkdir(parents=True, exist_ok=True)
    dest.write_bytes(data)
    stats["file_count"] += 1
    stats["total_bytes"] += size
    if size > stats["max_file_bytes"]:
        stats["max_file_bytes"] = size
        stats["max_file_path"] = rel
    prefix = rel.split("/", 1)[0]
    stats["categories"][prefix] = stats["categories"].get(prefix, 0) + 1


def top_with_exact(rows, key: str, cap: int = 25):
    exact = [r for r in rows if r[0].lower() == key]
    rest = [r for r in rows if r[0].lower() != key]
    return (exact + rest)[:cap]


def export_shards(input_db: Path, out_dir: Path):
    stats = {
        "file_count": 0,
        "total_bytes": 0,
        "max_file_bytes": 0,
        "max_file_path": "",
        "categories": {},
    }
    out_dir.parent.mkdir(parents=True, exist_ok=True)

    with closing(readonly(input_db)) as db, tempfile.TemporaryDirectory(
        dir=out_dir.parent, prefix="_data_tmp_"
    ) as tmp:
        stage = Path(tmp) / "out"
        stage.mkdir()

        # 1. stats.json
        stats_row = db.execute("SELECT value FROM meta WHERE key='stats'").fetchone()
        require(stats_row is not None, "Missing meta['stats']")
        meta_stats = json.loads(stats_row[0])
        require(
            meta_stats.get("profile") == "open" and meta_stats.get("tier") == "core",
            f"Unexpected profile/tier: {meta_stats.get('profile')}/{meta_stats.get('tier')}",
        )
        meta_stats.pop("aliases", None)
        write_file(stage, "stats.json", compact(meta_stats), stats)

        # 2. morphemes.json + m/<fnv1a32>.json
        morphemes = []
        m_hashes = set()
        m_rows = db.execute(
            "SELECT part, kind, category, gloss, member_count, examples_json "
            "FROM morpheme_list ORDER BY rowid"
        ).fetchall()
        for part, kind, category, gloss, member_count, examples_json in m_rows:
            examples = json.loads(examples_json)
            morphemes.append(
                {
                    "part": part,
                    "kind": kind,
                    "category": category,
                    "gloss": gloss,
                    "count": member_count,
                    "examples": examples,
                }
            )
            h = fnv1a32(part)
            require(h not in m_hashes, f"Morpheme hash collision for {part}")
            m_hashes.add(h)
            members = db.execute(
                "SELECT headword, zh_brief, has_family FROM morpheme_members "
                "WHERE part=? ORDER BY score DESC, w_lower ASC",
                (part,),
            ).fetchall()
            m_doc = {
                "part": part,
                "kind": kind,
                "category": category,
                "gloss": gloss,
                "members": [[hw, zh, int(bool(hf))] for hw, zh, hf in members],
            }
            write_file(stage, f"m/{h:08x}.json", compact(m_doc), stats)
        write_file(stage, "morphemes.json", compact({"items": morphemes}), stats)

        # 3. e/<bucket>.json (preserve exact payload_json escaping for EC/ML tokens)
        entry_buckets = [[] for _ in range(ENTRY_BUCKETS)]
        entry_count = 0
        for w_lower, raw in db.execute(
            "SELECT w_lower, payload_json FROM entries_doc ORDER BY w_lower"
        ):
            require("EC" not in raw and "ML" not in raw, f"Reserved marker in {w_lower}")
            doc = json.loads(raw)
            require(doc.get("headword", "").lower() == w_lower, f"Headword mismatch: {w_lower}")
            check_sources(doc)
            check_text(raw)
            b = fnv1a32(w_lower) & (ENTRY_BUCKETS - 1)
            entry_buckets[b].append(compact(w_lower) + ":" + raw)
            entry_count += 1
        for i, parts in enumerate(entry_buckets):
            if parts:
                write_file(stage, f"e/{i:03x}.json", "{" + ",".join(parts) + "}", stats)

        # 4. a/<bucket>.json (best lemma per form_lower matching score DESC, w_lower ASC)
        alias_buckets = [[] for _ in range(ALIAS_BUCKETS)]
        seen_alias = set()
        alias_count = 0
        for (
            form_lower,
            lemma_lower,
            headword,
            zh_brief,
            pos_brief,
            kind,
            has_family,
            has_seg,
            score,
        ) in db.execute(
            "SELECT a.form_lower, a.lemma_lower, s.headword, s.zh_brief, s.pos_brief, "
            "s.kind, s.has_family, s.has_seg, s.score "
            "FROM aliases_idx a JOIN suggest_idx s ON a.lemma_lower = s.w_lower "
            "ORDER BY a.form_lower ASC, s.score DESC, s.w_lower ASC"
        ):
            if form_lower in seen_alias:
                continue
            seen_alias.add(form_lower)
            flags = (4 if kind == "morpheme" else 0) | (2 if has_family else 0) | (1 if has_seg else 0)
            b = fnv1a32(form_lower) & (ALIAS_BUCKETS - 1)
            val = compact([lemma_lower, headword, zh_brief, pos_brief, flags, score])
            alias_buckets[b].append(compact(form_lower) + ":" + val)
            alias_count += 1
        for i, parts in enumerate(alias_buckets):
            if parts:
                write_file(stage, f"a/{i:02x}.json", "{" + ",".join(parts) + "}", stats)

        # 5. Prefix suggest (s1.json, s2/<hex>.json, hot s3/<hex>.json) & Chinese reverse index
        s1 = defaultdict(list)
        s2 = defaultdict(list)
        zh_all = defaultdict(list)
        for (
            w_lower,
            headword,
            zh_brief,
            pos_brief,
            kind,
            has_family,
            has_seg,
            score,
        ) in db.execute(
            "SELECT w_lower, headword, zh_brief, pos_brief, kind, has_family, has_seg, score "
            "FROM suggest_idx ORDER BY score DESC, w_lower ASC"
        ):
            flags = (4 if kind == "morpheme" else 0) | (2 if has_family else 0) | (1 if has_seg else 0)
            tup = [headword, zh_brief, pos_brief, flags, score]
            if w_lower:
                c1 = w_lower[0]
                if not HAN.match(c1):
                    s1[c1].append(tup)
                if len(w_lower) >= 2 and not HAN.match(w_lower[0]) and not HAN.match(w_lower[1]):
                    s2[w_lower[:2]].append(tup)
            if zh_brief:
                for ch in set(HAN.findall(zh_brief)):
                    zh_all[ch].append(tup)

        s1_out = {c1: top_with_exact(rows, c1, 25) for c1, rows in sorted(s1.items())}
        write_file(stage, "s1.json", compact(s1_out), stats)

        hot_s2_count = 0
        for p2, rows in sorted(s2.items()):
            h2 = hex_utf8(p2)
            if len(rows) <= HOT_S2_THRESHOLD:
                write_file(stage, f"s2/{h2}.json", compact({"r": rows}), stats)
            else:
                hot_s2_count += 1
                write_file(
                    stage,
                    f"s2/{h2}.json",
                    compact({"s": 1, "top": top_with_exact(rows, p2, 25)}),
                    stats,
                )
                s3 = defaultdict(list)
                for tup in rows:
                    wl = tup[0].lower()
                    if len(wl) >= 3:
                        s3[wl[:3]].append(tup)
                for p3, r3 in sorted(s3.items()):
                    write_file(stage, f"s3/{hex_utf8(p3)}.json", compact({"r": r3}), stats)

        # 6. Chinese reverse suggest (zhot.json, zh/<cpHex>.json, z/<bucket>.json)
        zhot = {}
        z_buckets = [{} for _ in range(ZH_BUCKETS)]
        for ch, rows in sorted(zh_all.items()):
            if len(rows) > HOT_ZH_THRESHOLD:
                zhot[ch] = len(rows)
                write_file(stage, f"zh/{ord(ch):x}.json", compact(rows[:HOT_ZH_CAP]), stats)
            else:
                b = ord(ch) & (ZH_BUCKETS - 1)
                z_buckets[b][ch] = rows
        write_file(stage, "zhot.json", compact(zhot), stats)
        for i, mapping in enumerate(z_buckets):
            if mapping:
                write_file(stage, f"z/{i:02x}.json", compact(mapping), stats)

        require(
            stats["file_count"] < MAX_FILES,
            f"Too many shard files: {stats['file_count']} >= {MAX_FILES}",
        )

        # Atomic swap into out_dir (clear stale previous shards cleanly)
        backup = None
        if out_dir.exists():
            backup = Path(tmp) / "old_out"
            out_dir.rename(backup)
        stage.rename(out_dir)
        if backup and backup.exists():
            shutil.rmtree(backup)

    stats.update(
        {
            "entries": entry_count,
            "aliases": alias_count,
            "morphemes": len(morphemes),
            "hot_s2": hot_s2_count,
            "hot_zh": len(zhot),
        }
    )
    print(compact(stats))


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--input", type=Path, default=DEFAULT_INPUT)
    parser.add_argument("--out", type=Path, default=DEFAULT_OUT)
    args = parser.parse_args()
    export_shards(args.input, args.out)


if __name__ == "__main__":
    main()
