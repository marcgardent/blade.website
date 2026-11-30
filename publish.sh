#!/bin/sh
# Publishes blade.ludopant.com: the site, and the application built by
# `make web-blade` (its folder is the argument) in comics/. The branch
# gh-pages holds one commit only, so that old builds do not pile up.
set -eu
app=$1
here=$(cd "$(dirname "$0")" && pwd)
out=$(mktemp -d)
trap 'rm -rf "$out"' EXIT
cp -r "$here/site/." "$out/"
cp -r "$app/." "$out/comics/"
if grep -q "$HOME" -r "$out"; then
    echo "A path of this machine is in what would be published" >&2
    exit 1
fi
if [ "${DRY_RUN:-}" ]; then
    rm -rf "$DRY_RUN" && cp -r "$out" "$DRY_RUN"
    exit 0
fi
git -C "$out" init -q -b gh-pages
git -C "$out" add -A
git -C "$out" commit -qm "Publish"
git -C "$out" push -f "$(git -C "$here" remote get-url origin)" gh-pages
