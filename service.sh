#!/usr/bin/env bash
# Keeps the server running on macOS: it starts at login and restarts if it stops.
#   ./service.sh install      starts it now, from this folder
#   ./service.sh uninstall    stops it and removes it
# CAPTAINS_LABEL names the service (default local.captains). CAPTAINS_PORT, CAPTAINS_HOSTS,
# CAPTAINS_DATA and T3_PORT are passed on to the server as they are set at install.
set -euo pipefail

root="$(cd "$(dirname "$0")" && pwd)"
label="${CAPTAINS_LABEL:-local.captains}"
plist="$HOME/Library/LaunchAgents/$label.plist"
log="$HOME/Library/Logs/$label.log"
domain="gui/$(id -u)"
die() { printf '%s\n' "$*" >&2; exit 1; }
xml() { printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'; }

stop() {
  launchctl bootout "$domain/$label" 2>/dev/null || true
  # launchd takes a moment to let go of the old one.
  for _ in 1 2 3 4 5 6 7 8 9 10; do
    launchctl print "$domain/$label" >/dev/null 2>&1 || return 0
    sleep 0.3
  done
}

case "${1:-}" in
  install)
    [ -f "$root/.build/dist/index.html" ] || die "Run ./build.sh first."
    node="$(command -v node)" || die "Node.js is not on your PATH."
    t3="$(command -v t3)" || die "t3 is not on your PATH."
    stop
    mkdir -p "$(dirname "$plist")" "$(dirname "$log")"
    {
      cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key><string>$(xml "$label")</string>
  <key>ProgramArguments</key>
  <array><string>$(xml "$node")</string><string>server/main.ts</string></array>
  <key>WorkingDirectory</key><string>$(xml "$root")</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>ThrottleInterval</key><integer>10</integer>
  <key>StandardOutPath</key><string>$(xml "$log")</string>
  <key>StandardErrorPath</key><string>$(xml "$log")</string>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key><string>$(xml "$(dirname "$node"):$(dirname "$t3"):/usr/bin:/bin:/usr/sbin:/sbin")</string>
    <key>T3_BIN</key><string>$(xml "$t3")</string>
EOF
      for name in CAPTAINS_PORT CAPTAINS_HOSTS CAPTAINS_DATA T3_PORT; do
        [ -n "${!name:-}" ] && printf '    <key>%s</key><string>%s</string>\n' "$name" "$(xml "${!name}")"
      done
      printf '  </dict>\n</dict>\n</plist>\n'
    } > "$plist"
    launchctl bootstrap "$domain" "$plist"
    echo "Running from $root. Log: $log"
    ;;
  uninstall)
    stop
    rm -f "$plist"
    echo "Removed $label."
    ;;
  *)
    die "Usage: ./service.sh install | uninstall"
    ;;
esac
