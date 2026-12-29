#!/bin/bash
set -eu
cd "$(dirname "$0")/.."
mkdir -p build data/database dist reports
clang -framework Foundation src/simplify.m -o build/simplify
clang -framework Foundation -framework CoreServices tests/lookup.m -o build/lookup
python3 src/ingest.py MN MI ML NA WN GO SO NC EC
python3 src/enrich.py ZH OD EN
python3 src/prepare.py finish
python3 src/render.py > reports/build.log 2>&1
python3 scripts/compile.py >> reports/build.log 2>&1
if [ -e dist/WordFamily.dictionary ]; then mv dist/WordFamily.dictionary "dist/old-$(date +%s)"; fi
mv build/full/objects/WordFamily.dictionary dist/
python3 tests/check.py
python3 scripts/audit.py

