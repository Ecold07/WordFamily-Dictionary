#!/usr/bin/env python3
"""Export MDict UTF-8 source, plus a binary MDX when mdict-utils is available.

Optional packaging from dist-open/mdx:
  python3 -m pip install mdict-utils==1.3.14
  mdict --title title.html --description description.html -a WordFamily-open-core.txt WordFamily-open-core.mdx
Keep style.css, Sources.txt and LICENSE.txt next to the dictionary.
"""
from html import escape
from urllib.parse import quote

from export_open_db import (DIST, LICENSE, NAME, ROOT, Link, archive, check_text, display,
                            documents, notices, offline_input, redirects, release_args, require)


def html(doc):
    parts = ['<link rel="stylesheet" href="style.css"><h1>', escape(doc["headword"]), "</h1>"]
    for label, runs in display(doc):
        value = "".join('<a href="entry://' + quote(s, safe="") + '">' + escape(s) + "</a>"
                        if isinstance(s, Link) else escape(s) for s in runs)
        if label == "音标":
            parts.append('<span class="ipa">' + value + "</span>")
        elif label == "来源":
            parts.append("<footer>" + value + "</footer>")
        elif label == "例句":
            parts.append('<div class="ex">' + value.replace("　", "<span>", 1) + "</span></div>")
        else:
            parts.append("<p><b>" + escape(label) + "</b>" + value + "</p>")
    return "".join(parts)


def record(file, name, body):
    require("\n" not in name + body and "\r" not in name + body and name != "</>", "Invalid MDict record")
    check_text(name + body)
    file.write(name + "\r\n" + body + "\r\n</>\r\n")


def main():
    release_args(__doc__)
    out = DIST / "mdx"
    out.mkdir(parents=True, exist_ok=True)
    source, binary = out / (NAME + ".txt"), out / (NAME + ".mdx")
    with offline_input() as (db, info), source.open("w", encoding="utf-8", newline="") as stream:
        for doc in documents(db):
            record(stream, doc["headword"], html(doc))
        count = info["entries"]
        for name, lemma, _ in redirects(db):
            record(stream, name, "@@@LINK=" + lemma)
            count += 1
    print(source.name, source.stat().st_size, "bytes", count, "keys", flush=True)
    title = "WordFamily 英汉词族深度词典 · Open Core"
    description = escape(notices()["Sources.txt"]).replace("\n", "<br>")
    (out / "title.html").write_text(title, encoding="utf-8")
    (out / "description.html").write_text(description, encoding="utf-8")
    css = (ROOT / "templates/style.css").read_text(encoding="utf-8")
    check_text(css)
    (out / "style.css").write_text(css, encoding="utf-8")
    try:
        from mdict_utils.writer import MDictWriter, pack_mdx_txt
    except ImportError:
        print(__doc__)
        archive(out, [source.name, "style.css", "title.html", "description.html"])
        return

    entries = pack_mdx_txt(str(source))
    require(len(entries) == count, "MDict key count mismatch")
    writer = MDictWriter(entries, title=title, description=description, encoding="UTF-8")
    tmp = binary.with_suffix(".mdx.part")
    with tmp.open("wb") as f:
        writer.write(f)
    tmp.replace(binary)
    print(binary.name, binary.stat().st_size, "bytes", LICENSE)
    archive(out, [binary.name, "style.css"])


if __name__ == "__main__":
    main()
