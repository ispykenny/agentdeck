# Security

AgentDeck runs on your Mac with Accessibility permission and a local server on `127.0.0.1:47321`, so security reports matter.

**Please report vulnerabilities privately** through [GitHub's private vulnerability reporting](https://github.com/ispykenny/agentdeck/security/advisories/new), not in a public issue. Include what you found, how to reproduce it, and what an attacker could do. You'll get a reply within a week.

Only the latest release is supported. Fixes ship as a new release, and the one-line installer picks them up when you run it again.

## What AgentDeck touches

- **Network:** listens only on `127.0.0.1`. Sends nothing off your Mac.
- **Claude Code:** a hook and a status line that forward events and usage numbers to the local daemon.
- **Accessibility:** reads Grok Bot's sidebar (bot names and status), and clicks an agent's row in Grok Bot or Flock when you press its key. Conversation text is never read.
- **Files:** state and logs in `~/.agentdeck`.
