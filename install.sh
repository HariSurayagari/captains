#!/usr/bin/env bash
# Builds Captains against the T3 Code version you have installed.
#   ./install.sh                 finds your version on macOS
#   ./install.sh 0.1.18-nightly.20261219.6491
#   CAPTAINS_DIR=~/somewhere ./install.sh
set -euo pipefail

here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
dir="${CAPTAINS_DIR:-$HOME/t3code-captains}"
upstream="https://github.com/pingdotgg/t3code.git"
mark="Captains sidebar (added by install.sh)"

say() { printf '\n%s\n' "$*"; }
die() { printf '\n%s\n' "$*" >&2; exit 1; }

command -v git >/dev/null || die "Install git first."
command -v vp >/dev/null || die "Install Vite+ first, the tool T3 Code builds with: https://viteplus.dev/guide/
Then open a new terminal and run this again."

version="${1:-}"
if [ -z "$version" ]; then
  for app in "/Applications/T3 Code (Nightly).app" "/Applications/T3 Code.app" "$HOME/Applications/T3 Code (Nightly).app" "$HOME/Applications/T3 Code.app"; do
    [ -d "$app" ] || continue
    version="$(defaults read "$app/Contents/Info" CFBundleShortVersionString)"
    break
  done
fi
[ -n "$version" ] || die "Couldn't find T3 Code. Copy the version from About T3 Code and run: ./install.sh <version>"
version="${version#v}"
say "T3 Code $version → $dir"

if [ -e "$dir" ]; then
  # Only ever replace a checkout this script made and nobody has edited.
  [ "$(git -C "$dir" log -1 --format=%s 2>/dev/null || true)" = "$mark" ] && [ -z "$(git -C "$dir" status --porcelain)" ] ||
    die "$dir already exists and has something in it that this script didn't make. Move it, or set CAPTAINS_DIR."
  git -C "$dir" fetch --quiet --depth 1 origin "refs/tags/v$version" || die "T3 Code has no release tag v$version."
  git -C "$dir" checkout --quiet --detach FETCH_HEAD
else
  git -c advice.detachedHead=false clone --quiet --depth 1 --branch "v$version" "$upstream" "$dir" || die "T3 Code has no release tag v$version."
fi

cd "$dir"
patch=""
for candidate in "$here/src/patches/$version.patch" "$here"/src/patches/*.patch; do
  if [ -f "$candidate" ] && git apply --check "$candidate" 2>/dev/null; then patch="$candidate"; break; fi
done
if [ -z "$patch" ]; then
  die "T3 Code $version changed the same lines Captains does, and there's no patch for it yet.
Paste this into an agent:

  Add the Captains sidebar in $here/src to the T3 Code $version
  checkout in $dir. Copy src/captains to apps/web/src/components/captains.
  Then apply the newest patch in src/patches with git apply --3way and
  resolve the conflicts, keeping what Captains does. Run vp i, type check
  apps/web, then build it with: vp build --outDir $dir/dist"
fi
git apply "$patch"
cp -R "$here/src/captains" apps/web/src/components/
grep -qx '/dist' .git/info/exclude 2>/dev/null || { mkdir -p .git/info; echo '/dist' >> .git/info/exclude; }
git add -A apps/web/src
git -c user.name=captains -c user.email=captains@localhost -c commit.gpgsign=false commit --quiet --no-verify -m "$mark"

say "Installing packages"
vp i
say "Building"
(cd apps/web && T3CODE_WEB_SOURCEMAP=0 vp build --outDir "$dir/dist" --emptyOutDir)

# The dithered planet. Never overwrites a Moonlight you already have.
themes="$HOME/.t3/userdata/themes"
if [ -e "$themes/moonlight.json" ] || [ -e "$themes/moonlight.png" ]; then
  say "You already have the Moonlight theme, so I left it alone."
else
  mkdir -p "$themes"
  cp "$here/theme/moonlight.png" "$here/theme/moonlight.json" "$themes/"
  say "Added the Moonlight theme."
fi

say "Done. In T3 Code, open View → Use Custom Frontend… and paste:

  $dir/dist

For the dithered planet, pick Moonlight in Settings → Appearance.
View → Restore Bundled Frontend takes you back."
