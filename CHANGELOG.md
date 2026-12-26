# Changelog

All notable changes to AgentDeck. The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/), and versions follow [SemVer](https://semver.org/).

## [Unreleased]

### Added
- One-line installer (`curl … | sh`) that installs the prebuilt, signed app and sets up Node.js with Homebrew when needed.
- Pressing a Flock agent's key opens that agent in Flock.
- The menu shows AgentDeck's version.
- Signed and notarized releases on GitHub.

### Fixed
- Pressing a Grok bot's key works when Grok Bot was closed or still starting: AgentDeck waits for Grok to load and keeps the bot selected while Grok restores its last chat.
- Pressing a key for an agent whose name has spaces (like "Email Inbox Manager") now opens that agent.
- The Accessibility permission now survives rebuilds when a signing certificate is available.

## [0.1.0]

First version: Claude Code and Grok Bot agents on a Stream Deck, usage tiles, and the menu-bar app.
