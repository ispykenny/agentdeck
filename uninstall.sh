#!/bin/sh
# Removes AgentDeck: login items, the app, and the Claude Code hook. Pass --purge to also delete
# ~/.agentdeck (your key order and logs).
cd "$(dirname "$0")" || exit 1
for l in com.agentdeck.app com.agentdeck.daemon; do
  launchctl bootout "gui/$(id -u)/$l" 2>/dev/null
  rm -f "$HOME/Library/LaunchAgents/$l.plist"
done
pkill -x AgentDeck 2>/dev/null
rm -rf "$HOME/Applications/AgentDeck.app"   # its login item goes with it
node src/hooks.mjs --remove
[ "$1" = --purge ] && rm -rf "$HOME/.agentdeck"
tccutil reset All com.agentdeck.app >/dev/null 2>&1
echo "AgentDeck removed."
