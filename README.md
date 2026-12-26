<div align="center">

<img src="docs/logo.png" width="112" alt="AgentDeck logo">

# AgentDeck

**Your AI agents, live on an Elgato Stream Deck.**<br>
One key per agent: see at a glance which are working, which need you, and which are done. Press a key to jump straight to that agent.

[![CI](https://github.com/ispykenny/agentdeck/actions/workflows/ci.yml/badge.svg)](https://github.com/ispykenny/agentdeck/actions/workflows/ci.yml)
[![Release](https://img.shields.io/github/v/release/ispykenny/agentdeck?color=D97757)](https://github.com/ispykenny/agentdeck/releases/latest)
[![macOS 14+](https://img.shields.io/badge/macOS-14%2B-black?logo=apple)](#install)
[![License: MIT](https://img.shields.io/badge/license-MIT-blue)](LICENSE)
[![PRs welcome](https://img.shields.io/badge/PRs-welcome-3FB950)](CONTRIBUTING.md)

<br>

<img src="docs/keys.png" alt="A row of Stream Deck keys: Claude characters working, needing attention and done, Grok bots, and usage rings" width="100%">

</div>

<br>

## Install

```sh
curl -fsSL https://raw.githubusercontent.com/ispykenny/agentdeck/main/install.sh | sh
```

That's it. AgentDeck appears in your menu bar (▦) and opens a short setup checklist that turns green as you go. Run the same line again any time to update.

<details>
<summary><b>What the installer does</b></summary>
<br>

1. Downloads the latest release into `~/.agentdeck/src`.
2. Installs [Node.js](https://nodejs.org) with Homebrew if you don't have version 20 or newer.
3. Installs the signed, notarized `AgentDeck.app` into `~/Applications`.
4. Adds a Claude Code [hook](https://docs.claude.com/en/docs/claude-code/hooks) and [status line](https://code.claude.com/docs/en/statusline) that report to AgentDeck. Your settings are backed up first, and an existing status line is left alone.
5. Starts AgentDeck now and at login.

Nothing is sent off your Mac.
</details>

**You'll need** macOS 14 (Sonoma) or newer and a Stream Deck. Quit Elgato's Stream Deck app first: only one app can drive the device at a time.

## What the keys mean

| | Key | Meaning |
|:-:|---|---|
| 🟠 | Character flapping or bouncing, light sweeping the border | **Working** |
| 🟡 | Amber flash, character waving | **Needs you**: a permission prompt or a question |
| 🟢 | Green dot, character celebrating | **Done**: finished since you last looked |
| ⚪ | Standing still, blinking now and then | **Idle** |

**Press a key** to open that agent: its Terminal or iTerm2 tab, its window in VS Code, Cursor, or Zed, the bot in Grok Bot, or the agent in Flock.

## Supported agents

| | Status from | Press the key to |
|---|---|---|
| **Claude Code**: any terminal, editor, or the Claude desktop app | Claude Code hooks: instant and exact | Open its terminal tab or editor window |
| **[Flock](#flock)**: multi-agent terminal | Hooks, plus Flock's agent names and colors | Open that agent in Flock |
| **Grok Bot** (optional) | Grok Bot's sidebar, read through Accessibility | Open that bot in Grok Bot |
| **Usage tiles** | Claude Code's status line, Grok Bot's local cache | Switch between session and weekly limits |

Want another agent, like Codex, Cursor, Gemini CLI, or Aider? [Open an issue](https://github.com/ispykenny/agentdeck/issues/new/choose) or [add it](CONTRIBUTING.md#adding-an-agent): it's usually a hook plus a few lines in the daemon.

## Using it

**Choose what's on the deck.** Menu bar ▦ › **Agents…**: drag to set the key order, and switch off agents you don't want on the deck. The order is remembered by agent name, so it survives restarts. **Reset** goes back to every agent, in the order they appeared.

**Usage tiles.** A ring shows the percentage used, the account's name, and when the limit resets. It turns amber at 70% and red at 90%.

- **Claude:** one tile per signed-in account. Press it to switch between the 5-hour session limit and the weekly limit. It reads "no data yet" until Claude's next reply on that account. Available on Pro, Max and Ultra plans.
- **Grok:** your Grok Bot plan's weekly usage. Press it to open Grok Bot.

<details>
<summary><b>Already have a Claude Code status line?</b></summary>
<br>

AgentDeck leaves yours alone. To keep it and still get the usage tile, pass the status line's input on from your script:

```sh
input=$(cat)
printf '%s' "$input" | ~/.agentdeck/src/statusline.sh
# …then print your own status line as before
```
</details>

### Flock

When Claude Code runs inside Flock, a multi-agent terminal, AgentDeck uses Flock's agent names and colors, and pressing a key opens that agent in Flock.

## How it works

```mermaid
flowchart LR
    CC["Claude Code<br/>(hook + status line)"] -- events --> D
    D["AgentDeck daemon<br/>Node · 127.0.0.1:47321"] -- USB --> SD["Stream Deck"]
    SD -- key press --> D
    D -- "agentdeck://focus" --> A["AgentDeck.app<br/>menu bar"]
    A -- "sidebar status" --> D
    A <-- Accessibility --> G["Grok Bot · Flock"]
```

- **The daemon** (`src/daemon.mjs`) tracks agents, renders every key, and drives the Stream Deck over USB with [`@elgato-stream-deck/node`](https://github.com/Julusian/node-elgato-stream-deck).
- **The app** (`app/`, Swift) shows the setup checklist and the Agents window. It holds the macOS permissions, so it also reads Grok Bot's sidebar and brings an agent forward when you press its key.
- **The hooks** (`hook.sh`, `statusline.sh`) forward Claude Code's events to the daemon with a 1-second timeout. They never block Claude.

The local API is handy for scripting: `GET /state`, `GET /key.png?key=…`, `POST /prefs {"order": […], "hidden": […]}`.

### Privacy

Everything stays on your Mac. From Grok Bot, only bot names, status, and avatar shape and color are used. Conversation text is never read or stored. From Claude Code and Grok Bot's cache, only usage percentages and reset times are kept.

## Troubleshooting

<details>
<summary><b>Accessibility is switched on, but Setup still says "Needs setup"</b></summary>
<br>

macOS remembers the permission for one exact build of the app. If you built AgentDeck yourself without a signing certificate, each build counts as a new app. Select AgentDeck in System Settings › Privacy & Security › Accessibility and remove it with **–**, then click **Allow…** in AgentDeck's Setup and switch it on again. Release builds are signed, so they don't have this problem.
</details>

<details>
<summary><b>The Stream Deck stays blank</b></summary>
<br>

Quit Elgato's Stream Deck app (it holds on to the device), then unplug the deck and plug it back in. Check the log with `tail ~/.agentdeck/com.agentdeck.daemon.log`.
</details>

<details>
<summary><b>An agent doesn't show up</b></summary>
<br>

If no agents appear, open Setup and check that **Claude Code** is green. For more than one Claude Code config folder, list the extra ones in `~/.agentdeck/config-dirs`, one per line, and run the installer again.
</details>

<details>
<summary><b>Restart AgentDeck</b></summary>
<br>

```sh
launchctl kickstart -k gui/$(id -u)/com.agentdeck.daemon
```
</details>

## Uninstall

```sh
~/.agentdeck/src/uninstall.sh            # add --purge to also delete ~/.agentdeck
```

This removes the login items, the app, and the Claude Code hook. Your original Claude settings are backed up as `settings.json.bak.agentdeck`. If you installed from a clone, run `./uninstall.sh` there instead.

## Contributing

Contributions are welcome, from new agents and hardware support to better animations. [CONTRIBUTING.md](CONTRIBUTING.md) covers setup, how the pieces fit, and a walkthrough for adding an agent. To install from a clone:

```sh
git clone https://github.com/ispykenny/agentdeck && cd agentdeck
./install.sh             # builds the app from source
npm run preview          # render the keys to docs/keys.png, no Stream Deck needed
```

<br>

<div align="center">
<sub>MIT licensed · Not affiliated with Anthropic, Elgato, or the makers of Grok Bot or Flock.</sub>
</div>
