#!/usr/bin/env python3
"""Build a UTF-8 StarDict 2.4.2 book and a .syn index for unambiguous redirects."""
import struct

from export_open_db import (DIST, NAME, archive, check_text, display, documents, offline_input,
                            redirects, release_args, require)


def key_bytes(name):
    raw = name.encode("utf-8")
    require(0 < len(raw) < 256 and b"\0" not in raw, "Invalid StarDict key")
    return raw


def sort_key(row):
    # StarDict uses g_ascii_strcasecmp, then strcmp on the original UTF-8.
    return row[0].lower(), row[0]


def main():
    release_args(__doc__)
    folder = DIST / "stardict"
    folder.mkdir(parents=True, exist_ok=True)
    files = {ext: folder / (NAME + "." + ext) for ext in ("dict", "idx", "syn", "ifo")}
    with offline_input() as (db, info):
        entries = []
        with files["dict"].open("wb") as data:
            for doc in documents(db):
                name = doc["headword"]
                body = "\n".join(label + "　" + "".join(runs) for label, runs in display(doc))
                check_text(name + body)
                raw = body.encode("utf-8")
                entries.append((key_bytes(name), data.tell(), len(raw)))
                data.write(raw)
        require(len(entries) == info["entries"] and data.closed, "StarDict word count mismatch")
        indices = {}
        with files["idx"].open("wb") as idx:
            for i, (key, offset, size) in enumerate(sorted(entries, key=sort_key)):
                indices[key] = i
                idx.write(key + b"\0" + struct.pack(">II", offset, size))
        aliases = [(key_bytes(form), indices[key_bytes(lemma)]) for form, lemma, _ in redirects(db)]
        with files["syn"].open("wb") as syn:
            for key, index in sorted(aliases, key=sort_key):
                syn.write(key + b"\0" + struct.pack(">I", index))
        lines = [
            "StarDict's dict ifo file", "version=2.4.2", "bookname=WordFamily 英汉词族深度词典 · Open Core",
            f"wordcount={len(entries)}", f"synwordcount={len(aliases)}",
            "idxfilesize=" + str(files["idx"].stat().st_size), "sametypesequence=m",
            "author=Ecold07 & contributors", "date=" + info["updatedAt"].replace("-", "."),
            "description=CC BY-SA 4.0 · 来源与许可见 Sources.txt。Open Dictionary 2.0 部分内容由机器生成。",
        ]
        files["ifo"].write_bytes(("\n".join(lines) + "\n").encode("utf-8"))
    for path in files.values():
        print(path.name, path.stat().st_size, "bytes")
    archive(folder, [path.name for path in files.values()])


if __name__ == "__main__":
    main()
