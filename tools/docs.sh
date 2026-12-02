#!/bin/sh
# docs.sh build|serve: the documentation site, from docs/ with MkDocs.
#   build   writes site/ (strict: a broken link or a page missing from
#           the nav fails the build)
#   serve   http://127.0.0.1:8000, rebuilt as the docs change
# MkDocs and its theme (requirements-docs.txt, versions pinned) live in a
# virtualenv of their own, .venv-docs, made the first time.
set -eu
cd "$(dirname "$0")/.."
v=.venv-docs
if [ ! -x "$v/bin/mkdocs" ] || ! cmp -s requirements-docs.txt "$v/requirements-docs.txt"; then
    python3 -m venv "$v"
    "$v/bin/pip" install -q --disable-pip-version-check -r requirements-docs.txt
    cp requirements-docs.txt "$v/requirements-docs.txt"
fi
case ${1:-build} in
build) exec "$v/bin/mkdocs" build --strict --clean ;;
serve) exec "$v/bin/mkdocs" serve --strict ;;
*) echo "docs.sh build|serve" >&2; exit 2 ;;
esac
