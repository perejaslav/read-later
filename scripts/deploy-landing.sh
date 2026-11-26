#!/usr/bin/env bash
# Publishes the landing page to dmit (readlater.weierz.com, behind Cloudflare).
# scripts/build-landing.mjs bundles the page with the popup, shared modules,
# and icons its demo runs. Each upload is a new release; `current` switches
# only once the upload is complete, and older releases stay for rollback.
set -euo pipefail

cd "$(dirname "$0")/.."
test -s index.html

release="$(date -u +%Y%m%dT%H%M%SZ)-$(git rev-parse --short HEAD)-$$"
root=/var/www/readlater.weierz.com
build="$(mktemp -d)"
trap 'rm -rf "$build"' EXIT
# mktemp makes the folder private, and rsync carries that over to the
# release folder, which nginx must be able to read.
chmod 755 "$build"

bun scripts/build-landing.mjs "$build" "$release"
ssh -o BatchMode=yes dmit mkdir -p "$root/releases/$release"
rsync -az --chmod=Du=rwx,Dgo=rx,Fu=rw,Fgo=r -e 'ssh -o BatchMode=yes' \
  "$build/" "dmit:$root/releases/$release/"

ssh -o BatchMode=yes dmit bash -s -- "$root" "$release" <<'REMOTE'
set -euo pipefail
root=$1
release=$2
test -s "$root/releases/$release/index.html"
ln -s "releases/$release" "$root/current-$release"
mv -Tf "$root/current-$release" "$root/current"
REMOTE

printf 'Published %s to dmit (%s/current)\n' "$release" "$root"
