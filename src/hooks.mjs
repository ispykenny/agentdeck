// Registers (or removes) AgentDeck's status hook, and its usage status line where none is set, in every Claude Code config dir on this Mac:
// ~/.claude, $CLAUDE_CONFIG_DIR, and any extra config dirs listed in ~/.agentdeck/config-dirs.
// Usage: node src/hooks.mjs [--remove] [--check]
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HOME = os.homedir()
const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
export const HOOK = path.join(ROOT, 'hook.sh')
export const STATUSLINE = path.join(ROOT, 'statusline.sh')
const SL_MARK = 'agentdeck/statusline.sh'
// whose status line a config dir runs: ours (forwards usage limits), theirs (left alone), or none
const statusLineOf = s => !s.statusLine ? 'none' : s.statusLine.command?.includes(SL_MARK) ? 'ours' : 'theirs'
const EVENTS = ['SessionStart', 'UserPromptSubmit', 'PreToolUse', 'PostToolUse', 'PermissionRequest', 'Notification', 'Stop', 'SessionEnd']
const MARK = 'agentdeck/hook.sh'

export function configDirs() {
  const dirs = new Set([path.join(HOME, '.claude')])
  if (process.env.CLAUDE_CONFIG_DIR) dirs.add(process.env.CLAUDE_CONFIG_DIR)
  try {
    for (const l of fs.readFileSync(path.join(HOME, '.agentdeck/config-dirs'), 'utf8').split('\n'))
      if (l.trim() && !l.startsWith('#')) dirs.add(l.trim().replace(/^~/, HOME))
  } catch {}
  // Flock (multi-agent terminal) keeps one config dir per account
  const flock = path.join(HOME, 'Library/Application Support/Flock/Accounts')
  try { for (const d of fs.readdirSync(flock)) dirs.add(path.join(flock, d)) } catch {}
  return [...dirs].filter(d => fs.existsSync(d))
}

const installedIn = s => EVENTS.every(e => (s.hooks?.[e] || []).some(g => (g.hooks || []).some(h => h.command?.includes(MARK))))

export function status() {
  const dirs = configDirs().map(d => {
    let s = {}
    try { s = JSON.parse(fs.readFileSync(path.join(d, 'settings.json'), 'utf8')) } catch {}
    return { dir: d, installed: installedIn(s), statusLine: statusLineOf(s) }
  })
  return { dirs, installed: dirs.length > 0 && dirs.every(d => d.installed) }
}

export function apply({ remove = false } = {}) {
  const done = []
  for (const d of configDirs()) {
    const f = path.join(d, 'settings.json')
    let raw = '{}'
    try { raw = fs.readFileSync(f, 'utf8') } catch {}
    const s = JSON.parse(raw || '{}')
    if (fs.existsSync(f) && !fs.existsSync(f + '.bak.agentdeck')) fs.writeFileSync(f + '.bak.agentdeck', raw)
    s.hooks ||= {}
    for (const e of EVENTS) {
      s.hooks[e] = (s.hooks[e] || []).filter(g => !(g.hooks || []).some(h => h.command?.includes(MARK)))
      if (!remove) s.hooks[e].push({
        ...(e.endsWith('ToolUse') ? { matcher: '*' } : {}),
        hooks: [{ type: 'command', command: `'${HOOK}'`, timeout: 3 }],
      })
      if (!s.hooks[e].length) delete s.hooks[e]
    }
    if (!Object.keys(s.hooks).length) delete s.hooks
    // the status line carries usage limits; only claim it when nobody else has
    if (remove && statusLineOf(s) === 'ours') delete s.statusLine
    if (!remove && statusLineOf(s) === 'none') s.statusLine = { type: 'command', command: `'${STATUSLINE}'` }
    fs.writeFileSync(f, JSON.stringify(s, null, 2) + '\n')
    done.push(f)
  }
  return done
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const st = status()
    for (const d of st.dirs) console.log(d.installed ? '✓' : '✗', d.dir, d.statusLine === 'theirs' ? '(own status line: no usage tile)' : '')
    process.exit(st.installed ? 0 : 1)
  }
  const remove = process.argv.includes('--remove')
  for (const f of apply({ remove })) console.log(remove ? 'removed from' : 'installed in', f)
}
