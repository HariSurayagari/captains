#!/usr/bin/env bash
# Builds Captains against the T3 Code version you have installed.
#   curl -fsSL https://raw.githubusercontent.com/SoulSniper-V2/captains/main/install.sh | bash
#   ./install.sh                 the same, from a clone
#   ./install.sh 0.1.17          for a version it can't find by itself
#   CAPTAINS_DIR=~/somewhere ./install.sh
#
# It writes to three places: ~/t3code-captains (the build), ~/.captains (this repo and, if you
# don't have Vite+, a private copy of it) and ~/.t3/userdata/themes (the Moonlight theme).
set -euo pipefail

repo="https://github.com/SoulSniper-V2/captains.git"
upstream="https://github.com/pingdotgg/t3code.git"
home="$HOME/.captains"
dir="${CAPTAINS_DIR:-$HOME/t3code-captains}"
mark="Captains sidebar (added by install.sh)"

say() { printf '\n%s\n' "$*"; }
die() { printf '\n%s\n' "$*" >&2; exit 1; }

# Vite+ builds T3 Code. Uses yours, or keeps one in ~/.captains that nothing else sees.
find_vp() {
  command -v vp >/dev/null && return
  export VP_HOME="$home/tools"
  export PATH="$VP_HOME/bin:$PATH"
  [ -x "$VP_HOME/bin/vp" ] && return
  say "Getting Vite+, the tool T3 Code builds with"
  mkdir -p "$home/tools-home"
  local setup="$home/vite-plus.sh"
  curl -fsSL https://vite.plus -o "$setup" || die "Couldn't download Vite+. Check your connection and run this again."
  # Its own HOME, so it leaves your shell profile alone.
  HOME="$home/tools-home" VP_NODE_MANAGER=no CI=1 bash "$setup" >"$home/vite-plus.log" 2>&1 </dev/null ||
    die "Vite+ didn't install. The log is in $home/vite-plus.log"
  [ -x "$VP_HOME/bin/vp" ] || die "Vite+ didn't install. The log is in $home/vite-plus.log"
}

find_version() {
  local app
  for app in "/Applications/T3 Code (Nightly).app" "/Applications/T3 Code.app" "$HOME/Applications/T3 Code (Nightly).app" "$HOME/Applications/T3 Code.app"; do
    [ -d "$app" ] || continue
    defaults read "$app/Contents/Info" CFBundleShortVersionString
    return
  done
}

copy() {
  if command -v pbcopy >/dev/null; then printf %s "$1" | pbcopy
  elif [ -n "${WAYLAND_DISPLAY:-}" ] && command -v wl-copy >/dev/null; then printf %s "$1" | wl-copy
  elif [ -n "${DISPLAY:-}" ] && command -v xclip >/dev/null; then printf %s "$1" | xclip -selection clipboard
  else return 1; fi 2>/dev/null
}

get_source() {
  git -C "$dir" fetch --quiet --depth 1 origin "refs/tags/v$1" && git -C "$dir" checkout --quiet --detach FETCH_HEAD
}

# The patch for this version, or any other that fits the source in the current folder.
find_patch() {
  local candidate
  for candidate in "$1/$2.patch" "$1"/*.patch; do
    if [ -f "$candidate" ] && git apply --check "$candidate" 2>/dev/null; then echo "$candidate"; return; fi
  done
}

# The newest version with a patch that is older than this one. A release sorts after its nightlies.
newest_before() {
  local want="$2" file
  case "$want" in *-*) ;; *) want="$want-release" ;; esac
  for file in "$1"/*.patch; do
    file="$(basename "$file" .patch)"
    case "$file" in *-*) ;; *) file="$file-release" ;; esac
    if [ "$(printf '%s\n' "$file" "$want" | sort -V | head -n 1)" = "$file" ]; then echo "$file"; fi
  done | sort -V | tail -n 1 | sed 's/-release$//'
}

main() {
  # On a new Mac, git is a stub that only offers to install itself.
  git --version >/dev/null 2>&1 || die "Install git first. On a Mac, run: xcode-select --install"

  local here=""
  [ -n "${BASH_SOURCE[0]:-}" ] && here="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
  if [ -z "$here" ] || [ ! -d "$here/src/captains" ]; then
    # Piped from curl, so get the rest of the repo and run its copy of this script.
    here="$home/repo"
    if [ -d "$here/.git" ]; then
      git -C "$here" pull --quiet --ff-only || die "Couldn't update $here. If you changed it, move it and run this again."
    else
      mkdir -p "$home"
      git clone --quiet --depth 1 "$repo" "$here" || die "Couldn't download Captains."
    fi
    exec bash "$here/install.sh" "$@"
  fi

  local version="${1:-}"
  [ -n "$version" ] || version="$(find_version)"
  [ -n "$version" ] || die "Couldn't find T3 Code. Copy the version from About T3 Code and add it to the end:
  bash $here/install.sh <version>"
  version="${version#v}"
  say "T3 Code $version → $dir"

  if [ -e "$dir" ]; then
    # Only ever replace a checkout this script made and nobody has edited.
    { [ "$(git -C "$dir" config captains.made 2>/dev/null || true)" = yes ] ||
      [ "$(git -C "$dir" log -1 --format=%s 2>/dev/null || true)" = "$mark" ]; } && [ -z "$(git -C "$dir" status --porcelain)" ] ||
      die "$dir already exists and has something in it that this script didn't make. Move it, or set CAPTAINS_DIR."
    get_source "$version" || die "T3 Code has no release tag v$version."
  else
    git -c advice.detachedHead=false clone --quiet --depth 1 --branch "v$version" "$upstream" "$dir" || die "T3 Code has no release tag v$version."
    git -C "$dir" config captains.made yes
  fi

  cd "$dir"
  local patches="$here/src/patches" patch
  patch="$(find_patch "$patches" "$version")"
  if [ -z "$patch" ]; then
    # T3 Code changed the lines Captains does. An interface from a bit earlier still loads.
    local older
    older="$(newest_before "$patches" "$version")"
    [ -n "$older" ] || die "Captains needs T3 Code 0.1.17 or newer. You have $version."
    say "Captains isn't updated for $version yet, so this builds the interface from $older.
Run this again in a day or two to catch up."
    get_source "$older" || die "Couldn't download T3 Code $older."
    patch="$(find_patch "$patches" "$older")"
    [ -n "$patch" ] || die "Captains doesn't fit T3 Code $older. Please open an issue: https://github.com/SoulSniper-V2/captains/issues"
  fi
  git apply "$patch"
  cp -R "$here/src/captains" apps/web/src/components/
  grep -qx '/dist' .git/info/exclude 2>/dev/null || { mkdir -p .git/info; echo '/dist' >> .git/info/exclude; }
  git add -A apps/web/src
  git -c user.name=captains -c user.email=captains@localhost -c commit.gpgsign=false commit --quiet --no-verify -m "$mark"

  find_vp
  say "Getting packages"
  # Only what the interface needs, not the server or the mobile apps.
  vp i --frozen-lockfile --filter '@t3tools/web...' </dev/null
  say "Building"
  (cd apps/web && T3CODE_WEB_SOURCEMAP=0 vp build --outDir "$dir/dist" --emptyOutDir </dev/null)
  [ -f "$dir/dist/index.html" ] || die "The build finished without an index.html. Please open an issue: https://github.com/SoulSniper-V2/captains/issues"

  # The dithered planet. Never overwrites a Moonlight you already have.
  local themes="$HOME/.t3/userdata/themes"
  if [ -e "$themes/moonlight.json" ] || [ -e "$themes/moonlight.png" ]; then
    say "You already have the Moonlight theme, so I left it alone."
  else
    mkdir -p "$themes"
    cp "$here/theme/moonlight.png" "$here/theme/moonlight.json" "$themes/"
    say "Added the Moonlight theme."
  fi

  local copied=""
  copy "$dir/dist" && copied=" (it's on your clipboard)"
  say "Done. In T3 Code:

  1. Open View → Use Custom Frontend…
  2. Paste this path$copied:
     $dir/dist
  3. Choose Trust and Use.

For the dithered planet, pick Moonlight in Settings → Appearance.
View → Restore Bundled Frontend takes you back.
When T3 Code updates, run this again."
}

# Last, so a download that stops halfway runs nothing.
main "$@"
