#!/bin/sh
# Claude Code hook → AgentDeck daemon. Never blocks Claude: 1s timeout, always exits 0.
curl -s -m 1 -o /dev/null -H 'Content-Type: application/json' \
  -H "X-Pid: $PPID" \
  -H "X-Flock-Id: ${FLOCK_AGENT_ID:-}" \
  -H "X-Term: ${TERM_PROGRAM:-}" \
  -H "X-Entry: ${CLAUDE_CODE_ENTRYPOINT:-}" \
  -H "X-Bundle: ${__CFBundleIdentifier:-}" \
  --data-binary @- http://127.0.0.1:47321/claude
exit 0
