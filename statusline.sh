#!/bin/sh
# Claude Code status line → AgentDeck daemon. Claude Code hands the status line your plan's usage
# (rate_limits: 5-hour session and 7-day windows); AgentDeck forwards it and prints nothing, so your
# terminal looks the same. Never blocks Claude: 1s timeout.
curl -s -m 1 -o /dev/null -H 'Content-Type: application/json' \
  -H "X-Config-Dir: ${CLAUDE_CONFIG_DIR:-$HOME/.claude}" \
  --data-binary @- http://127.0.0.1:47321/usage
exit 0
