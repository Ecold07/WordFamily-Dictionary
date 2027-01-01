#!/usr/bin/env python3
"""Build the Yomitan v3 import ZIP, keeping at most one term bank in memory."""
import zipfile
from urllib.parse import quote

from export_open_db import (DIST, NAME, REPO, Link, batches, check_text, compact, display,
                            documents, notices, offline_input, redirects, release_args, require)


def link(word):
    return {"tag": "a", "href": "?query=" + quote(word, safe=""), "content": word}


def term(word, content, score):
    definition = {"type": "structured-content", "content": content}
    return [word, "", "", "", score, [definition], -1, ""]


def terms(db):
    for doc in documents(db):
        content = []
        for label, runs in display(doc):
            row = [{"tag": "span", "style": {"fontWeight": "bold"}, "content": label + "　"}]
            row.extend(link(s) if isinstance(s, Link) else s for s in runs)
            content.append({"tag": "div", "content": row})
        yield term(doc["headword"], content, int("OD" in doc["sources"]))
    for form, lemma, kind in redirects(db):
        yield term(form, [kind + " → ", link(lemma)], -1)


def main():
    release_args(__doc__)
    path = DIST / (NAME + "-yomitan.zip")
    tmp = path.with_suffix(".zip.part")
    attribution = notices()
    with offline_input() as (db, info), zipfile.ZipFile(tmp, "w", zipfile.ZIP_DEFLATED, compresslevel=6) as out:
        index = {
            "title": "WordFamily 英汉词族深度词典 · Open Core", "format": 3, "revision": info["updatedAt"],
            "author": "Ecold07 & contributors", "url": REPO, "sequenced": False,
            "sourceLanguage": "en", "targetLanguage": "zh", "attribution": attribution["Sources.txt"],
            "description": "英汉词族、构词、词源与双语例句。CC BY-SA 4.0，详见 Sources.txt。",
        }
        out.writestr("index.json", compact(index))
        for name, notice in attribution.items():
            out.writestr(name, notice)
        count = 0
        for i, bank in enumerate(batches(terms(db), 5000), 1):
            data = compact(bank)
            check_text(data)
            out.writestr(f"term_bank_{i}.json", data)
            count += len(bank)
        require(count >= info["entries"], "Incomplete term banks")
    with zipfile.ZipFile(tmp) as z:
        require(z.testzip() is None, "Yomitan ZIP failed CRC check")
    tmp.replace(path)
    print(path.name, path.stat().st_size, "bytes", count, "terms", i, "banks")


if __name__ == "__main__":
    main()
