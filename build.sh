#!/usr/bin/env bash
# Builds the T3 Code web interface with Captains and rooms added.
#   ./build.sh            writes ./.build/dist
# Everything stays inside ./.build. Nothing is installed and your T3 Code is not touched.
set -euo pipefail

version="0.1.17"
commit="7d83e0cad934e53da313b1e4e410695d9706669d" # what tag v$version pointed to when this was checked
pnpm_version="12.26.0"

root="$(cd "$(dirname "$0")" && pwd)"
work="$root/.build"
src="$work/t3code"
die() { printf '%s\n' "$*" >&2; exit 1; }

mkdir -p "$work"
# Package managers keep their caches and locks in here too, not in your home folder.
unset NPM_CONFIG_CACHE
export XDG_CACHE_HOME="$work/cache" XDG_STATE_HOME="$work/state" XDG_DATA_HOME="$work/data"
export PNPM_HOME="$work/pnpm" npm_config_update_notifier=false
export TMPDIR="$work/tmp" XDG_RUNTIME_DIR="$work/run"
mkdir -p "$TMPDIR" && mkdir -p -m 700 "$XDG_RUNTIME_DIR"

if [ ! -d "$src/.git" ]; then
  # The web app needs none of the vendored repositories, which are most of the download.
  git -c advice.detachedHead=false clone --quiet --depth 1 --filter=blob:none --no-checkout \
    --branch "v$version" https://github.com/pingdotgg/t3code.git "$src"
  git -C "$src" sparse-checkout set --no-cone '/*' '!/.repos/' '!/.claude/' '!/.cursor/' '!/.vscode/' '!/.agents/' '!.env*'
fi
case "$(git -C "$src" rev-parse HEAD)" in
  "$commit") ;;
  *) die "T3 Code v$version is not commit $commit. Check what changed before building." ;;
esac

git -C "$src" checkout --quiet --force HEAD
rm -rf "$src/apps/web/src/components/captains"
git -C "$src" apply "$root/src/patches/$version.patch"
cp -R "$root/src/captains" "$src/apps/web/src/components/"
cp "$root"/src/routes/* "$src/apps/web/src/routes/"

cd "$src"
npx --yes --cache "$work/npm-cache" "pnpm@$pnpm_version" install --frozen-lockfile --store-dir "$work/pnpm-store" --filter '@t3tools/web...' --filter '.' </dev/null
cd apps/web
T3CODE_WEB_SOURCEMAP=0 "$src/node_modules/.bin/vp" build --outDir "$work/dist" --emptyOutDir </dev/null
[ -f "$work/dist/index.html" ] || die "The build finished without an index.html."
echo "Built $work/dist"
