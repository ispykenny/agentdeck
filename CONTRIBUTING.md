# Contributing to AgentDeck

Thanks for helping! AgentDeck is small on purpose: a Node daemon, a Swift menu-bar app, and a few shell scripts. You can read the whole thing in an afternoon.

## Ways to help

- **Report a bug** or **suggest a feature** with the [issue forms](https://github.com/ispykenny/agentdeck/issues/new/choose).
- **Add an agent.** Codex, Cursor, Gemini CLI, Aider… anything that can tell AgentDeck when it's working, waiting, or done. See [Adding an agent](#adding-an-agent).
- **Support more hardware.** Only the 15-key Stream Deck MK.2 is tested day to day. Reports and fixes for the Mini, XL, Neo, + and Pedal are very welcome.
- **Polish the keys.** Characters, animations, and layout all live in `src/`.

Look for issues labeled [`good first issue`](https://github.com/ispykenny/agentdeck/labels/good%20first%20issue) to get started.

## Setup

You need macOS 14+, Node.js 20+, and Xcode Command Line Tools (`xcode-select --install`).

```sh
git clone https://github.com/ispykenny/agentdeck && cd agentdeck
./install.sh            # from a clone, installs that clone and builds the app from source
```

Re-run `./install.sh` after you change anything to install your version. For a faster loop:

| What | How |
|---|---|
| See the keys without a Stream Deck | `npm run preview` writes `docs/keys.png` from demo agents |
| Run the daemon in the foreground | `launchctl bootout gui/$(id -u)/com.agentdeck.daemon`, then `npm start` |
| Restart the installed daemon | `launchctl kickstart -k gui/$(id -u)/com.agentdeck.daemon` |
| Rebuild the app | `./app/build.sh`, then `./install.sh` (or copy `build/AgentDeck.app` to `~/Applications`) |
| Daemon log | `~/.agentdeck/com.agentdeck.daemon.log` |
| What happened on a key press | `~/.agentdeck/focus.log` |
| What the daemon knows | `curl -s 127.0.0.1:47321/state` |

**About signing.** macOS ties the Accessibility permission to the app's signature. `app/build.sh` signs with the first Developer ID or Apple Development certificate in your keychain, so the permission survives rebuilds. With no certificate the build is ad-hoc signed and every rebuild needs Accessibility granted again: remove AgentDeck from System Settings › Privacy & Security › Accessibility, then click **Allow…** in Setup. A free Apple Development certificate (sign in to Xcode with your Apple ID) is enough.

## How it fits together

| Path | What it does |
|---|---|
| `src/daemon.mjs` | The heart: tracks agents, owns the Stream Deck over USB, renders keys, serves `127.0.0.1:47321` |
| `src/claude-character.mjs`, `src/grok-avatars.mjs` | Characters and their animations |
| `src/hooks.mjs` | Adds and removes AgentDeck's Claude Code hook and status line |
| `hook.sh`, `statusline.sh` | What Claude Code runs; they forward events to the daemon and never block Claude |
| `app/` | The Swift menu-bar app: setup checklist, Agents window, Grok sidebar reader, and focusing an agent when its key is pressed (it holds the macOS permissions) |
| `install.sh`, `uninstall.sh` | Install, update, remove |

Pressing a key: the daemon opens `agentdeck://focus?kind=…`, and the app brings the agent forward (see `app/Focus.swift`). To see another app's accessibility tree while working on focus code, open `agentdeck://dump-ax?bundle=<bundle id>`: it writes `~/.agentdeck/ax-<bundle id>.txt`.

### Adding an agent

Every key is an agent object in the daemon (see the comment above `const agents` in `src/daemon.mjs`):

1. **Get status in.** Add a way for the agent to report: an HTTP route like `POST /claude`, a hook script, or a watcher on files or another app. Then call `upsert(key, { source: 'yours', name, status })` with `status` set to `working`, `attention` or `idle`, plus `done: true` when it finishes. Call `remove(key)` when the agent goes away. Use a stable `key` like `yours:<id>`.
2. **Draw it.** Give `renderKey` a look for `source: 'yours'`, or reuse the Claude character with a `tint`.
3. **Focus it.** Add a `kind` to `focus()` in the daemon and to `Focus.handle` in `app/Focus.swift`.
4. **Show it in the preview.** Add a demo entry under `PREVIEW` so `npm run preview` shows it.

## Pull requests

- Keep each PR to one change, and describe how you tested it (the template asks).
- Match the style around you: plain modern JavaScript (ES modules, no build step, no TypeScript), SwiftUI/AppKit with no dependencies, POSIX `sh` scripts that pass `shellcheck`.
- Keep comments short, and explain *why* rather than *what*.
- **Privacy is a feature.** AgentDeck never reads conversation content and never sends anything off the Mac. Changes that read more than they need won't be merged.
- Add a line under **Unreleased** in [CHANGELOG.md](CHANGELOG.md) if users will notice the change.

CI runs `shellcheck`, checks JavaScript syntax, renders the preview, and builds the app.

## Releasing (maintainers)

1. Move the **Unreleased** notes in `CHANGELOG.md` under the new version, and set `version` in `package.json`.
2. Tag and push: `git tag v0.2.0 && git push origin v0.2.0`.
3. The Release workflow builds, signs, notarizes, and attaches `AgentDeck.zip` to the GitHub release. The one-line installer always picks up the latest release.

By contributing you agree that your work is released under the [MIT License](LICENSE) and that you'll follow the [Code of Conduct](CODE_OF_CONDUCT.md).
