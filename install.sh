#!/bin/sh
# AgentDeck installer. Installs or updates AgentDeck; safe to run again any time.
#
#   curl -fsSL https://raw.githubusercontent.com/ispykenny/agentdeck/main/install.sh | sh
#
# Run like that, it downloads the latest release into ~/.agentdeck/src and installs the prebuilt,
# signed app. Run from a clone (./install.sh), it installs that clone and builds the app from source.
#
#   AGENTDECK_FROM_SOURCE=1   build the app from source even when a prebuilt one exists
#   AGENTDECK_HOME=PATH       where the downloaded copy lives (default ~/.agentdeck/src)
set -e
REPO=ispykenny/agentdeck

bold=$(printf '\033[1m'); dim=$(printf '\033[2m'); red=$(printf '\033[31m'); off=$(printf '\033[0m')
say()  { printf '%s→ %s%s\n' "$bold" "$1" "$off"; }
note() { printf '  %s%s%s\n' "$dim" "$1" "$off"; }
die()  { printf '%s✗ %s%s\n' "$red" "$1" "$off" >&2; exit 1; }

# ---------- checks ----------
[ "$(uname)" = Darwin ] || die "AgentDeck runs on macOS."
[ "$(sw_vers -productVersion | cut -d. -f1)" -ge 14 ] || die "AgentDeck needs macOS 14 (Sonoma) or newer."

# ---------- the code ----------
here=$(cd "$(dirname "$0")" 2>/dev/null && pwd || true)
if [ -n "$here" ] && [ -f "$here/src/daemon.mjs" ]; then
  ROOT=$here                                      # a clone: install it as it is
  FROM_SOURCE=${AGENTDECK_FROM_SOURCE:-1}
  TAG=
else
  ROOT=${AGENTDECK_HOME:-$HOME/.agentdeck/src}
  FROM_SOURCE=${AGENTDECK_FROM_SOURCE:-0}
  # the latest release's tag (GitHub redirects /releases/latest to /releases/tag/vX.Y.Z), else main
  TAG=$(curl -fsSLo /dev/null -w '%{url_effective}' "https://github.com/$REPO/releases/latest" 2>/dev/null | sed -n 's|.*/releases/tag/||p')
  say "Downloading AgentDeck ${TAG:-(main)}"
  tmp=$(mktemp -d)
  if [ -n "$TAG" ]; then ref=refs/tags/$TAG; else ref=refs/heads/main; fi
  curl -fsSL -o "$tmp.tar.gz" "https://github.com/$REPO/archive/$ref.tar.gz" &&
    tar xzf "$tmp.tar.gz" -C "$tmp" --strip-components 1 && [ -f "$tmp/src/daemon.mjs" ] ||
    { rm -rf "$tmp" "$tmp.tar.gz"; die "Couldn't download AgentDeck. Check your connection and try again."; }
  rm -f "$tmp.tar.gz"
  mkdir -p "$(dirname "$ROOT")"; rm -rf "$ROOT"; mv "$tmp" "$ROOT"
fi
cd "$ROOT"

# ---------- Node.js ----------
node_ok() { [ -n "$1" ] && [ "$("$1" -p 'process.versions.node.split(".")[0]' 2>/dev/null || echo 0)" -ge 20 ]; }
NODE=$(command -v node || true)
if ! node_ok "$NODE"; then
  if command -v brew >/dev/null; then
    say "Installing Node.js with Homebrew"
    brew install node >/dev/null
    NODE=$(brew --prefix)/bin/node
  fi
  node_ok "$NODE" || die "AgentDeck needs Node.js 20 or newer. Get it from https://nodejs.org, then run this again."
fi
NPM="$(dirname "$NODE")/npm"

say "Installing dependencies"
"$NPM" ci --silent --no-fund --no-audit --omit=dev 2>/dev/null || "$NPM" install --silent --no-fund --no-audit --omit=dev

# ---------- the app ----------
APP="$HOME/Applications/AgentDeck.app"
rm -rf build/AgentDeck.app; mkdir -p build
if [ "$FROM_SOURCE" = 0 ] && [ -n "$TAG" ] &&
   curl -fsSL -o build/AgentDeck.zip "https://github.com/$REPO/releases/download/$TAG/AgentDeck.zip" 2>/dev/null; then
  say "Installing AgentDeck.app"
  ditto -x -k build/AgentDeck.zip build && rm build/AgentDeck.zip
else
  if ! xcode-select -p >/dev/null 2>&1; then
    xcode-select --install 2>/dev/null || true
    die "Building AgentDeck needs Apple's Command Line Tools. Finish the install window that just opened, then run this again."
  fi
  say "Building AgentDeck.app"
  ./app/build.sh >/dev/null
fi

mkdir -p "$HOME/Applications"
launchctl bootout "gui/$(id -u)/com.agentdeck.app" 2>/dev/null || true; rm -f "$HOME/Library/LaunchAgents/com.agentdeck.app.plist" # pre-0.2
pkill -x AgentDeck 2>/dev/null || true
rm -rf "$APP" && cp -R build/AgentDeck.app "$APP"
# register with Launch Services so macOS knows AgentDeck by name (permission lists, login items)
/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister -f "$APP"

# ---------- Claude Code ----------
say "Connecting Claude Code"
chmod +x hook.sh statusline.sh
"$NODE" src/hooks.mjs

# ---------- start ----------
say "Starting AgentDeck"
AGENTS="$HOME/Library/LaunchAgents"; mkdir -p "$AGENTS" "$HOME/.agentdeck"
plist() { # label, program args (as <string> elements)
  cat > "$AGENTS/$1.plist" <<PLIST
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0"><dict>
  <key>Label</key><string>$1</string>
  <key>ProgramArguments</key><array>$2</array>
  <key>WorkingDirectory</key><string>$ROOT</string>
  <key>RunAtLoad</key><true/>
  <key>KeepAlive</key><true/>
  <key>StandardOutPath</key><string>$HOME/.agentdeck/$1.log</string>
  <key>StandardErrorPath</key><string>$HOME/.agentdeck/$1.log</string>
</dict></plist>
PLIST
  launchctl bootout "gui/$(id -u)/$1" 2>/dev/null || true
  i=0; while launchctl print "gui/$(id -u)/$1" >/dev/null 2>&1 && [ $i -lt 50 ]; do sleep 0.2; i=$((i+1)); done
  launchctl bootstrap "gui/$(id -u)" "$AGENTS/$1.plist"
}
plist com.agentdeck.daemon "<string>$NODE</string><string>$ROOT/src/daemon.mjs</string>"
open "$APP"   # the app adds itself as a login item

echo
say "AgentDeck is running: look for ▦ in your menu bar."
note "The setup window walks you through the rest."
pgrep -xq "Stream Deck" && note "Quit Elgato's Stream Deck app: only one app can drive the device at a time."
note "Update: run this again.  Uninstall: $ROOT/uninstall.sh"
