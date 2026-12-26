// AgentDeck: shows every Claude Code agent on an Elgato Stream Deck, one key per agent.
// Claude status arrives from a global hook (hook.sh → POST /claude). Keys animate while an
// agent works, flash amber when it needs you, and show a green dot when it has finished.
import http from 'node:http'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { execFile, execFileSync } from 'node:child_process'
import { promisify } from 'node:util'
const run = promisify(execFile)
import { fileURLToPath } from 'node:url'
import { listStreamDecks, openStreamDeck } from '@elgato-stream-deck/node'
import { createCanvas, loadImage, GlobalFonts } from '@napi-rs/canvas'
import { grokBotAvatars, loadShape, drawBot, botPose, grokUsage } from './grok-avatars.mjs'
import { claudePose, drawClaude, DEFAULT_COLOR as CLAUDE_CLAY } from './claude-character.mjs'
import { status as hookStatusRaw, apply as applyHooks, configDirs } from './hooks.mjs'

const ROOT = path.dirname(path.dirname(fileURLToPath(import.meta.url)))
const HOME = os.homedir()
const PORT = 47321
const STATE_DIR = path.join(HOME, '.agentdeck')
const STATE_FILE = path.join(STATE_DIR, 'state.json')
const FLOCK_AGENTS = path.join(HOME, 'Library/Application Support/Flock/agents.json')
const FPS = 12
let hookCache = { at: 0, v: null }
const hookStatus = () => { if (Date.now() - hookCache.at > 5000) hookCache = { at: Date.now(), v: hookStatusRaw().installed }; return hookCache.v }
const log = (...a) => console.log(new Date().toISOString(), ...a)

fs.mkdirSync(STATE_DIR, { recursive: true })
try { GlobalFonts.registerFromPath('/System/Library/Fonts/SFNS.ttf', 'SF') } catch {}

// ---------- palette ----------
const TINTS = { clay: '#D9774F', amber: '#E3A13B', sage: '#5FAE6E', teal: '#3A9E9A', sky: '#4F8BD9', iris: '#8B6FD9', rose: '#D9668F', graphite: '#6E6A64' }
const C = { claude: '#D97757', attention: '#F5A524', done: '#3FB950', text: '#F2EEE8', dim: '#8A857E' }

// ---------- agents ----------
// agent: { key, source, id, name, tint, status: working|attention|idle, done, cwd, pid, app,
//          firstSeen, lastEvent, inTool, transcript }
const agents = new Map()

// User preferences from the Agents window: key order and hidden agents, by a stable identity
// ("claude:Name" / "grok:Name") so they survive restarts and new sessions of the same agent.
const PREFS_FILE = path.join(STATE_DIR, 'prefs.json')
let prefs = { order: [], hidden: [] }
try { prefs = { ...prefs, ...JSON.parse(fs.readFileSync(PREFS_FILE, 'utf8')) } } catch {}
const ident = a => `${a.source}:${a.name}`
function setPrefs(p) {
  invalidate()
  prefs = { order: Array.isArray(p.order) ? p.order : prefs.order, hidden: Array.isArray(p.hidden) ? p.hidden : prefs.hidden }
  fs.writeFileSync(PREFS_FILE, JSON.stringify(prefs, null, 1))
  lastSig = []
}
// Every agent in display order: the user's order first, then newcomers in the order they appeared.
function ordered() {
  const rank = new Map(prefs.order.map((id, i) => [id, i]))
  return [...agents.values()].sort((a, b) =>
    (rank.get(ident(a)) ?? 1e9) - (rank.get(ident(b)) ?? 1e9) || a.firstSeen - b.firstSeen)
}
// What each physical key shows
// what's on the keys, in order; cached because frames ask 12× a second and it only changes on events
let layoutCache = null
const invalidate = () => { layoutCache = null }
const layout = () => layoutCache ||= ordered().filter(a => !prefs.hidden.includes(ident(a)))

function loadState() {
  try {
    const s = JSON.parse(fs.readFileSync(STATE_FILE, 'utf8'))
    for (const a of s.agents || []) agents.set(a.key, a)
    invalidate()
  } catch {}
}
let saveTimer
function saveState() {
  clearTimeout(saveTimer)
  saveTimer = setTimeout(() => {
    fs.writeFileSync(STATE_FILE, JSON.stringify({ agents: [...agents.values()] }, null, 1))
  }, 500)
}

function upsert(key, fields) {
  invalidate()
  let a = agents.get(key)
  if (!a) {
    a = { key, status: 'idle', done: false, firstSeen: Date.now(), lastEvent: Date.now(), ...fields }
    agents.set(key, a)
    log('+ agent', a.name, key)
  } else Object.assign(a, fields)
  saveState()
  return a
}
function remove(key) {
  const a = agents.get(key)
  if (!a) return
  agents.delete(key)
  invalidate()
  log('- agent', a.name, key)
  saveState()
}

// ---------- Flock names & tints ----------
let flockCache = { mtime: 0, byId: new Map(), bySession: new Map() }
function flockInfo(flockId, sessionId) {
  try {
    const m = fs.statSync(FLOCK_AGENTS).mtimeMs
    if (m !== flockCache.mtime) {
      const list = JSON.parse(fs.readFileSync(FLOCK_AGENTS, 'utf8'))
      flockCache = { mtime: m, byId: new Map(list.map(a => [a.id, a])), bySession: new Map(list.map(a => [a.sessionId, a])) }
    }
  } catch { return null }
  return (flockId && flockCache.byId.get(flockId)) || flockCache.bySession.get(sessionId) || null
}

// ---------- process helpers ----------
const alive = pid => { if (!pid) return true; try { process.kill(pid, 0); return true } catch (e) { return e.code === 'EPERM' } }
function findClaudePid(pid) {
  // hook.sh's parent is usually claude, sometimes a shell in between: walk up to the claude process
  try {
    const rows = execFileSync('/bin/ps', ['-axo', 'pid=,ppid=,comm='], { encoding: 'utf8' }).trim().split('\n')
    const t = new Map(rows.map(r => { const m = r.trim().match(/^(\d+)\s+(\d+)\s+(.*)$/); return [Number(m[1]), { ppid: Number(m[2]), comm: m[3] }] }))
    for (let p = pid, n = 0; p > 1 && n < 6; n++) {
      const e = t.get(p); if (!e) break
      if (/claude/i.test(path.basename(e.comm))) return p
      p = e.ppid
    }
  } catch {}
  return pid
}

// ---------- Claude hook events ----------
function onClaude(ev, h) {
  const sid = ev.session_id
  if (!sid) return
  const key = 'claude:' + sid
  const event = ev.hook_event_name
  if (event === 'SessionEnd') { if (ev.reason !== 'clear') remove(key); return }

  const flock = flockInfo(h['x-flock-id'], sid)
  const name = flock?.name || path.basename(ev.cwd || '') || 'Claude'
  const app = flock ? 'Flock' : h['x-entry'] === 'claude-desktop' ? 'Claude' : termApp(h['x-term'])
  const pid = agents.get(key)?.pid || findClaudePid(Number(h['x-pid']) || 0)
  // a backfilled placeholder for this process hands its place to the real session
  const ph = 'claude-pid:' + pid
  if (agents.has(ph) && !agents.has(key)) {
    const old = agents.get(ph); agents.delete(ph); invalidate()
    upsert(key, { name, pid, firstSeen: old.firstSeen })
  }
  const existing = agents.get(key)
  const a = upsert(key, {
    source: 'claude', id: sid, name, cwd: ev.cwd, app, transcript: ev.transcript_path,
    flockId: flock?.id || h['x-flock-id'] || undefined, bundle: h['x-bundle'] || undefined,
    tint: TINTS[flock?.tint] || C.claude, lastEvent: Date.now(),
    pid,
  })
  switch (event) {
    case 'UserPromptSubmit': a.status = 'working'; a.done = false; a.inTool = false; break
    case 'PreToolUse': a.status = 'working'; a.inTool = true; break
    case 'PostToolUse': case 'PostToolUseFailure': a.status = 'working'; a.inTool = false; break
    case 'PermissionRequest': a.status = 'attention'; break
    case 'Notification':
      if (ev.notification_type === 'permission_prompt' || ev.notification_type === 'elicitation_dialog') a.status = 'attention'
      break
    case 'Stop': a.status = 'idle'; a.inTool = false; a.done = true; break
    case 'SessionStart': if (!existing) a.status = 'idle'; break
  }
  saveState()
}
function termApp(t = '') {
  return { Apple_Terminal: 'Terminal', 'iTerm.app': 'iTerm', vscode: 'Visual Studio Code', ghostty: 'Ghostty', WarpTerminal: 'Warp', WezTerm: 'WezTerm' }[t] || null
}

// Esc-interrupts fire no Stop hook; Claude writes "[Request interrupted by user]" to the transcript instead.
function interrupted(a) {
  try {
    const st = fs.statSync(a.transcript)
    if (st.mtimeMs <= a.lastEvent) return false
    const fd = fs.openSync(a.transcript, 'r')
    const len = Math.min(st.size, 8192), buf = Buffer.alloc(len)
    fs.readSync(fd, buf, 0, len, st.size - len); fs.closeSync(fd)
    const tail = buf.toString('utf8').trim().split('\n').slice(-3).join('\n')
    return tail.includes('[Request interrupted by user')
  } catch { return false }
}

// Running Claude processes that haven't sent a hook yet (e.g. idle since the daemon started).
// Keyed by pid until their first hook arrives, which takes over the key slot.
// runs every 5s; async, so a slow ps never freezes the key animations
let backfilling = false
async function backfill() {
  if (backfilling) return
  backfilling = true
  try { await backfillOnce() } catch {} finally { backfilling = false }
}
async function backfillOnce() {
  let rows
  try { rows = (await run('/bin/ps', ['-axo', 'pid=,comm=,command='], { maxBuffer: 16 << 20 })).stdout.trim().split('\n') } catch { return }
  const tracked = new Set([...agents.values()].map(a => a.pid))
  for (const r of rows) {
    const m = r.trim().match(/^(\d+)\s+(\S+)\s+(.*)$/)
    if (!m || m[2] !== 'claude' || / -p( |$)|--print/.test(m[3])) continue
    const pid = Number(m[1])
    if (tracked.has(pid)) continue
    const sid = m[3].match(/--(?:session-id|resume)[ =]([0-9a-f-]{36})/)?.[1]
    const flock = sid ? flockInfo(null, sid) : null
    let cwd = ''
    try { cwd = (await run('/usr/sbin/lsof', ['-a', '-p', String(pid), '-d', 'cwd', '-Fn'])).stdout.match(/^n(.*)$/m)?.[1] || '' } catch {}
    if ([...agents.values()].some(a => a.pid === pid)) continue // a hook claimed it meanwhile
    upsert('claude-pid:' + pid, {
      source: 'claude', name: flock?.name || m[3].match(/--name (.+?)(?= --|$)/)?.[1] || path.basename(cwd) || 'Claude',
      cwd, pid, flockId: flock?.id, app: flock || m[3].includes('Application Support/Flock') ? 'Flock' : null, tint: TINTS[flock?.tint] || C.claude, status: 'idle',
    })
  }
}

function sweep() {
  const now = Date.now()
  for (const a of [...agents.values()]) {
    if (a.source !== 'claude') continue
    if (!alive(a.pid)) { remove(a.key); continue }
    if (a.status !== 'idle' && interrupted(a)) { a.status = 'idle'; a.inTool = false; a.lastEvent = now; saveState() }
    if (now - a.lastEvent > 12 * 3600e3) remove(a.key)
  }
}

// ---------- Grok (from AgentDeck Helper's Accessibility snapshot of Grok Bot) ----------
// Only the sidebar ("Bots") is read; conversation content in the snapshot is ignored and never stored.
// Each bot is an AXButton with class "sand-agent-item"; its description is "Name, Flag, Flag…".
// ---------- usage limits (via the status line) ----------
// One tile per Claude account. Only the two percentages and reset times are kept.
const PLAN = { claude_max: 'Max', claude_pro: 'Pro', claude_team: 'Team', claude_enterprise: 'Enterprise' }
// Flock's own names for its Claude accounts (config dir → "Personal"), re-read when Flock's prefs change
const FLOCK_PREFS = path.join(HOME, 'Library/Preferences/app.flock.Flock.plist')
let flockAccounts = { mtime: -1, byDir: new Map() }
async function refreshFlockAccounts() {
  let m = 0
  try { m = fs.statSync(FLOCK_PREFS).mtimeMs } catch {}
  if (m === flockAccounts.mtime) return
  const byDir = new Map()
  try {
    const xml = (await run('/usr/bin/plutil', ['-extract', 'accounts', 'raw', '-o', '-', FLOCK_PREFS])).stdout.trim()
    for (const a of JSON.parse(Buffer.from(xml, 'base64').toString('utf8')))
      if (a.configDir && a.name) byDir.set(path.resolve(a.configDir), a.name)
  } catch {}
  flockAccounts = { mtime: m, byDir }
}
// which account a config dir is signed in to, and what to call it: Flock's name for it, else the
// organization's name for team plans, else the plan ("Max")
function accountOf(dir) {
  const files = [path.join(dir, '.claude.json')]
  if (path.resolve(dir) === path.join(HOME, '.claude')) files.unshift(path.join(HOME, '.claude.json'))
  for (const f of files) {
    try {
      const o = JSON.parse(fs.readFileSync(f, 'utf8')).oauthAccount
      if (!o?.accountUuid) continue
      const plan = PLAN[o.organizationType] || 'Claude'
      const team = /team|enterprise/.test(o.organizationType || '') && o.organizationName
      return { id: o.accountUuid, plan, label: flockAccounts.byDir.get(path.resolve(dir)) || team || plan }
    } catch {}
  }
  return { id: dir, plan: 'Claude', label: flockAccounts.byDir.get(path.resolve(dir)) || 'Claude' }
}
const win = w => w && Number.isFinite(w.used_percentage) ? { pct: w.used_percentage, resetsAt: (w.resets_at || 0) * 1000 } : null
function onUsage(ev, h) {
  const rl = ev.rate_limits
  if (!rl || !(rl.five_hour || rl.seven_day)) return
  const acct = accountOf(h['x-config-dir'] || path.join(HOME, '.claude'))
  const key = 'usage:' + acct.id, prev = agents.get(key)
  upsert(key, { source: 'usage', provider: 'claude', name: acct.label, plan: acct.plan, status: 'idle', done: false, lastEvent: Date.now(),
    session: win(rl.five_hour) || prev?.session || null, week: win(rl.seven_day) || prev?.week || null })
}
// A tile for every signed-in Claude account straight away, so they all show before their first
// numbers arrive (usage comes with Claude's next reply in a session on that account).
function syncClaudeAccounts() {
  for (const dir of configDirs()) {
    const acct = accountOf(dir)
    if (acct.id === dir) continue // not signed in
    const key = 'usage:' + acct.id, a = agents.get(key)
    if (!a) upsert(key, { source: 'usage', provider: 'claude', name: acct.label, plan: acct.plan, status: 'idle', done: false, session: null, week: null })
    else if (a.name !== acct.label) upsert(key, { name: acct.label })
  }
}
// Grok's weekly usage, from Grok Bot's local cache (it refreshes it itself; nothing is fetched)
function syncGrokUsage() {
  const u = grokUsage(), key = 'usage:grok'
  if (!u) { if (agents.has(key)) remove(key); return }
  const week = { pct: u.pct, resetsAt: u.resetsAt }, a = agents.get(key)
  if (!a || JSON.stringify(a.week) !== JSON.stringify(week))
    upsert(key, { source: 'usage', provider: 'grok', name: 'Grok', plan: u.plan, status: 'idle', done: false, week, session: null, showWeek: true })
}
const usedNow = w => !w ? null : w.resetsAt && Date.now() > w.resetsAt ? 0 : w.pct
function until(ms) {
  const m = Math.max(0, Math.round((ms - Date.now()) / 60000))
  if (m < 60) return m + 'm'
  if (m < 48 * 60) return Math.floor(m / 60) + 'h' + (m < 600 && m % 60 ? ' ' + m % 60 + 'm' : '')
  return Math.round(m / 1440) + 'd'
}

const GROK_WORKING = /working|thinking|running|responding|typing|busy|in progress|generating/i
const GROK_ATTENTION = /needs (you|input|approval)|approval|waiting for you|awaiting|action required/i
const seenGrokFlags = new Set()
function grokBots(win) {
  const bots = []
  for (let i = 0; i < win.length; i++) {
    const n = win[i]
    if (n.role !== 'AXButton' || !/(^| )sand-agent-item( |$)/.test(n.cls || '')) continue
    const kids = []
    for (let j = i + 1; j < win.length && win[j].d > n.d; j++) kids.push(win[j])
    const name = kids.find(k => k.role === 'AXStaticText')?.value || (n.desc || '').split(', ')[0]
    if (!name) continue
    const desc = n.desc || ''
    const flags = (desc.startsWith(name) ? desc.slice(name.length) : desc).split(',').map(f => f.trim()).filter(Boolean)
    const markers = kids.map(k => `${k.desc || ''} ${k.cls || ''}`).join(' ')
    bots.push({ name, flags, markers })
  }
  return bots
}
let grokHealth = { installed: fs.existsSync('/Applications/Grok Bot.app'), running: false, accessibility: null, helperSeen: 0 }
function onGrok(s) {
  grokHealth = { ...grokHealth, running: !!s.running, accessibility: !!s.trusted, helperSeen: Date.now() }
  if (!s.running) { for (const a of [...agents.values()]) if (a.source === 'grok') remove(a.key); return }
  const win = (s.windows || []).find(w => w.some(n => /sand-agents-sidebar/.test(n.cls || '')))
  if (!win) return // window closed or minimized: keep the last known bots
  const bots = grokBots(win)
  const avatars = grokBotAvatars()
  const live = new Set()
  for (const b of bots) {
    const key = 'grok:' + b.name
    live.add(key)
    for (const f of b.flags) if (!seenGrokFlags.has(f)) { seenGrokFlags.add(f); log('grok flag seen:', JSON.stringify(f)) }
    const text = b.flags.join(' ') + ' ' + b.markers
    const status = GROK_ATTENTION.test(text) ? 'attention' : GROK_WORKING.test(text) ? 'working' : 'idle'
    const done = status === 'idle' && /unread/i.test(b.flags.join(' '))
    const a = agents.get(key)
    if (!a || a.status !== status || a.done !== done)
      upsert(key, { source: 'grok', id: b.name, name: b.name, app: 'Grok Bot', status, done, lastEvent: Date.now(), avatar: avatars.get(b.name) })
    else if (avatars.get(b.name) && JSON.stringify(avatars.get(b.name)) !== JSON.stringify(a.avatar)) a.avatar = avatars.get(b.name)
  }
  for (const a of [...agents.values()]) if (a.source === 'grok' && !live.has(a.key)) remove(a.key)
}

// ---------- HTTP ----------
const server = http.createServer((req, res) => {
  if (req.method === 'POST' && req.url === '/claude') {
    let body = ''
    req.on('data', d => (body += d))
    req.on('end', () => { try { onClaude(JSON.parse(body), req.headers) } catch (e) { log('bad event', e.message) } res.end('ok') })
  } else if (req.url === '/state') {
    res.setHeader('Content-Type', 'application/json')
    const shown = layout().slice(0, keys.length || 15).map(a => a.key)
    res.end(JSON.stringify({
      device: deck ? { name: deck.PRODUCT_NAME, keys: keys.length } : null,
      hooks: hookStatus(),
      grok: grokHealth,
      prefs,
      agents: ordered().map(a => ({ key: a.key, ident: ident(a), source: a.source, name: a.name, status: a.status, done: a.done,
        tint: a.tint, app: a.app, cwd: a.cwd, plan: a.plan, hidden: prefs.hidden.includes(ident(a)), keyIndex: shown.indexOf(a.key) })),
    }, null, 2))
  } else if (req.method === 'POST' && req.url === '/prefs') {
    let body = ''
    req.on('data', d => (body += d))
    req.on('end', () => { try { setPrefs(JSON.parse(body)); res.end('ok') } catch (e) { res.statusCode = 400; res.end(e.message) } })
  } else if (req.method === 'POST' && req.url === '/install-hooks') {
    try { applyHooks(); res.end(JSON.stringify(hookStatus())) } catch (e) { res.statusCode = 500; res.end(e.message) }
  } else if (req.method === 'POST' && req.url === '/usage') {
    let body = ''
    req.on('data', d => (body += d))
    req.on('end', () => { try { onUsage(JSON.parse(body), req.headers) } catch (e) { log('bad usage', e.message) } res.end('ok') })
  } else if (req.method === 'POST' && req.url === '/grok') {
    let body = ''
    req.on('data', d => (body += d))
    req.on('end', () => {
      try { onGrok(JSON.parse(body)) } catch (e) { log('bad grok', e.message) }
      res.end('ok')
    })
  } else if (req.url.startsWith('/key.png?')) {
    const q = new URL(req.url, 'http://x').searchParams
    const ag = agents.get(q.get('key'))
    if (!ag) { res.statusCode = 404; return res.end() }
    const size = Math.min(288, Math.max(36, Number(q.get('size')) || 144))
    res.setHeader('Content-Type', 'image/png'); res.setHeader('Cache-Control', 'no-store')
    res.end(renderKey(ag, Date.now(), size).toBuffer('image/png'))
  } else { res.statusCode = 404; res.end() }
})

// ---------- rendering ----------
const glyphs = {}
async function loadGlyphs() {
  // Grok's icon comes from the installed app (nothing is bundled); the Claude character is drawn in code.
  glyphs.grokIcon = await appIcon('/Applications/Grok Bot.app', 'grok')
}
async function appIcon(app, name) {
  const out = path.join(STATE_DIR, 'cache', name + '.png')
  try {
    if (!fs.existsSync(out)) {
      fs.mkdirSync(path.dirname(out), { recursive: true })
      const icon = execFileSync('/usr/bin/defaults', ['read', path.join(app, 'Contents/Info'), 'CFBundleIconFile'], { encoding: 'utf8' }).trim()
      execFileSync('/usr/bin/sips', ['-s', 'format', 'png', '-Z', '256', path.join(app, 'Contents/Resources', icon.endsWith('.icns') ? icon : icon + '.icns'), '--out', out])
    }
    return await loadImage(out)
  } catch { return null }
}

function roundRect(x, X, Y, W, H, r) { x.beginPath(); x.roundRect(X, Y, W, H, r) }

function fitText(x, s, max) {
  if (x.measureText(s).width <= max) return s
  while (s.length > 1 && x.measureText(s + '…').width > max) s = s.slice(0, -1)
  return s + '…'
}

const STATUS_LABEL = { working: 'working', attention: 'needs you', idle: 'idle' }

const USAGE_COLOR = p => p >= 90 ? '#E5484D' : p >= 70 ? '#F5A524' : C.claude
function renderUsage(x, a) {
  const T = 44, tx = 14, ty = 4, cx = tx + T / 2, cy = ty + T / 2
  const weekly = !!a.showWeek, w = weekly ? a.week : a.session, other = weekly ? a.session : a.week
  const pct = usedNow(w)
  roundRect(x, tx, ty, T, T, 11); x.fillStyle = '#FFFFFF'; x.fill()
  // the ring: a light track, filled clockwise from 12 o'clock
  const R = 15.5, LW = 5
  x.lineWidth = LW; x.lineCap = 'round'
  x.beginPath(); x.arc(cx, cy, R, 0, Math.PI * 2); x.strokeStyle = '#EDE9E4'; x.stroke()
  if (pct > 0) {
    x.beginPath(); x.arc(cx, cy, R, -Math.PI / 2, -Math.PI / 2 + Math.PI * 2 * Math.min(1, pct / 100))
    x.strokeStyle = pct >= 70 || a.provider !== 'grok' ? USAGE_COLOR(pct) : '#1A1A1A'; x.stroke()
  }
  x.textAlign = 'center'; x.fillStyle = '#1A1A1A'
  const txt = pct == null ? '–' : pct > 0 && pct < 1 ? '<1%' : Math.round(pct) + '%'
  x.font = `700 ${txt.length > 3 ? 10 : 11.5}px SF`; x.fillText(txt, cx, cy + 4)
  // labels: which window, then when it resets (or the other window's figure)
  x.font = '600 10.5px SF'; x.fillStyle = C.text
  x.fillText(fitText(x, a.name, 68), 36, 60)
  // then which limit, and when it resets
  x.font = '500 8.5px SF'; x.fillStyle = pct >= 90 ? USAGE_COLOR(pct) : C.dim
  x.fillText(fitText(x, !a.session && !a.week ? 'no data yet' : (weekly ? 'week' : 'session') + (w?.resetsAt > Date.now() ? ' · ' + until(w.resetsAt) : ''), 68), 36, 70)
}

// one canvas per size, reused every frame (callers copy the pixels out before the next render)
const canvases = new Map()
function renderKey(a, t, size) {
  let cv = canvases.get(size)
  if (!cv) canvases.set(size, cv = createCanvas(size, size))
  const x = cv.getContext('2d')
  x.setTransform(1, 0, 0, 1, 0, 0); x.globalAlpha = 1; x.setLineDash([])
  const s = size / 72
  x.scale(s, s)
  x.fillStyle = '#000'; x.fillRect(0, 0, 72, 72)
  if (!a) return cv
  if (a.source === 'usage') { renderUsage(x, a); return cv }

  const flash = a.status === 'attention' ? 0.5 + 0.5 * Math.sin(t / 180) : 0
  if (a.status === 'attention') { x.fillStyle = `rgba(245,165,36,${0.12 + 0.22 * flash})`; x.fillRect(0, 0, 72, 72) }

  // tile
  const T = 44, tx = 14, ty = 4
  x.save()
  // every character stands on a white tile; idle ones simply stand still
  roundRect(x, tx, ty, T, T, 11); x.fillStyle = '#FFFFFF'; x.fill(); x.clip()
  if (a.source === 'grok') {
    const drawn = a.avatar && drawBot(x, a.avatar.shape, a.avatar.color, tx + T / 2, ty + T * 0.88, T * 0.68,
      botPose(a.id || a.name, t / 1000, a.status, a.done))
    if (drawn) {}
    else if (glyphs.grokIcon) { const I = glyphs.grokIcon, m = I.width * 0.09; x.drawImage(I, m, m, I.width - 2 * m, I.height - 2 * m, tx - 1, ty - 1, T + 2, T + 2) }
  } else if (a.source === 'claude') {
    // Flappy Claude, in the agent's colour (Flock's colour when it has one, else the game's clay)
    drawClaude(x, tx + T / 2, ty + T * 0.86, T * 0.92, a.tint && a.tint !== C.claude ? a.tint : CLAUDE_CLAY,
      claudePose(a.key, t / 1000, a.status, a.done))
  }
  x.restore()

  // working: a light sweeping around the tile border
  if (a.status === 'working') {
    x.save()
    roundRect(x, tx - 2.5, ty - 2.5, T + 5, T + 5, 13)
    x.lineWidth = 2.5; x.strokeStyle = 'rgba(255,255,255,0.9)'
    const per = 4 * (T + 5); x.setLineDash([per * 0.28, per * 0.72]); x.lineDashOffset = -((t / 1400) % 1) * per
    x.lineCap = 'round'; x.stroke(); x.restore()
  }
  if (a.status === 'attention') {
    roundRect(x, tx - 2.5, ty - 2.5, T + 5, T + 5, 13); x.lineWidth = 2.5; x.strokeStyle = C.attention; x.stroke()
  }
  // badges
  if (a.done && a.status === 'idle') badge(x, tx + T - 2, ty + 2, C.done)
  if (a.status === 'attention') { badge(x, tx + T - 2, ty + 2, C.attention); x.fillStyle = '#000'; x.font = 'bold 9px SF'; x.textAlign = 'center'; x.fillText('!', tx + T - 2, ty + 5.5) }

  // labels
  x.textAlign = 'center'
  x.font = '600 10.5px SF'; x.fillStyle = C.text
  x.fillText(fitText(x, a.name, 68), 36, 60)
  const st = a.status === 'idle' && a.done ? 'done' : STATUS_LABEL[a.status]
  x.font = '500 8.5px SF'
  x.fillStyle = a.status === 'attention' ? C.attention : a.status === 'working' ? '#fff' : st === 'done' ? C.done : C.dim
  x.fillText(st, 36, 70)
  return cv
}
function badge(x, cx, cy, color) {
  x.beginPath(); x.arc(cx, cy, 6, 0, Math.PI * 2); x.fillStyle = '#000'; x.fill()
  x.beginPath(); x.arc(cx, cy, 4.5, 0, Math.PI * 2); x.fillStyle = color; x.fill()
}

// ---------- device ----------
let deck = null, keys = [], lastSig = []
async function connect() {
  const list = await listStreamDecks()
  if (!list.length) return
  deck = await openStreamDeck(list[0].path, { resetToLogoOnClose: true })
  keys = deck.CONTROLS.filter(c => c.type === 'button' && c.feedbackType === 'lcd').sort((a, b) => a.index - b.index)
  lastSig = []
  await deck.setBrightness(75)
  await deck.clearPanel()
  log('connected', deck.PRODUCT_NAME, keys.length, 'keys')
  deck.on('down', c => onPress(c.index))
  deck.on('error', e => { log('device error', e.message); const d = deck; deck = null; d?.close().catch(() => {}) })
}

function onPress(i) {
  const a = layout()[i]
  if (!a) return
  if (a.source === 'usage') { // Claude: flip session ↔ week. Grok only has a weekly limit: open Grok Bot.
    if (a.provider === 'grok') execFile('/usr/bin/open', ['-a', 'Grok Bot'], () => {})
    else { a.showWeek = !a.showWeek; saveState() }
    return
  }
  a.done = false; saveState()
  focus(a)
}

// Bring the agent's own window forward. AgentDeck.app does it (it holds the Accessibility and
// Automation permissions): Flock's agent, the Terminal/iTerm2 tab, the Grok bot, or the app.
async function focus(a) {
  const q = new URLSearchParams()
  if (a.source === 'grok') q.set('kind', 'grok'), q.set('name', a.name)
  else if (a.app === 'Flock' || a.flockId) q.set('kind', 'flock'), q.set('id', a.flockId || ''), q.set('name', a.name || '')
  else {
    const bundle = a.bundle || { Terminal: 'com.apple.Terminal', iTerm: 'com.googlecode.iterm2', Claude: 'com.anthropic.claudefordesktop' }[a.app] || ''
    let tty = ''
    if (a.pid && /Terminal|iterm2/.test(bundle)) try { tty = (await run('/bin/ps', ['-o', 'tty=', '-p', String(a.pid)])).stdout.trim() } catch {}
    q.set('kind', tty ? 'tty' : 'app'); q.set('bundle', bundle); q.set('tty', tty); q.set('cwd', a.cwd || ''); q.set('app', a.app || '')
  }
  execFile('/usr/bin/open', ['-g', 'agentdeck://focus?' + q], e => {
    if (e) execFile('/usr/bin/open', ['-a', a.source === 'grok' ? 'Grok Bot' : a.app || 'Terminal'], () => {}) // app missing
  })
}

let drawing = false
async function frame() {
  if (!deck) return
  if (drawing) return
  drawing = true
  const t = Date.now()
  try {
    const shown = layout()
    for (const k of keys) {
      const a = shown[k.index]
      // Grok characters are always alive (blinks, glances); they redraw only when their pose changes
      // characters redraw only when their pose changes (the border sweep and amber flash still run every frame)
      const pose = !a ? '' : a.source === 'usage' ? JSON.stringify([a.showWeek, a.session, a.week, Math.floor(t / 60000)])
        : a.source === 'grok' ? (a.avatar ? JSON.stringify(botPose(a.id || a.name, t / 1000, a.status, a.done)) : '')
        : JSON.stringify(claudePose(a.key, t / 1000, a.status, a.done))
      const animated = a && (a.status === 'working' || a.status === 'attention')
      const sig = a ? `${a.name}|${a.status}|${a.done}|${a.tint}|${a.avatar?.shape}${a.avatar?.color}|${pose}` : ''
      if (!animated && lastSig[k.index] === sig) continue
      lastSig[k.index] = animated ? null : sig
      const W = k.pixelSize.width
      const img = renderKey(a, t, W).getContext('2d').getImageData(0, 0, W, W).data
      await deck.fillKeyBuffer(k.index, img, { format: 'rgba' })
    }
  } catch (e) { log('draw error', e.message) }
  drawing = false
}

// ---------- main ----------
await loadGlyphs()
if (process.env.PREVIEW) {
  const S = 144, out = createCanvas(S * 8 + 66, S * 1 + 20), o = out.getContext('2d')
  o.fillStyle = '#222'; o.fillRect(0, 0, out.width, out.height)
  const demo = [
    { source: 'claude', name: 'api', status: 'working', tint: TINTS.sage },
    { source: 'claude', name: 'web-app', status: 'attention', tint: TINTS.clay },
    { source: 'claude', name: 'docs', status: 'idle', done: true, tint: C.claude },
    { source: 'grok', name: 'Research', status: 'working', avatar: { shape: 'blob', color: 'violet' } },
    { source: 'grok', name: 'Inbox', status: 'idle', done: true, avatar: { shape: 'tablet', color: 'orange' } },
    { source: 'grok', name: 'Travel', status: 'idle', avatar: { shape: 'wedge', color: 'green' } },
    { source: 'usage', provider: 'claude', name: 'Personal', status: 'idle', session: { pct: 42, resetsAt: Date.now() + 132 * 60000 }, week: { pct: 18, resetsAt: Date.now() + 4 * 86400000 } },
    { source: 'usage', provider: 'grok', name: 'Grok', status: 'idle', showWeek: true, week: { pct: 23, resetsAt: Date.now() + 6.9 * 86400000 } },
  ]
  for (const d of demo) if (d?.avatar) await loadShape(d.avatar.shape)
  const stripOf = { ...demo[Number(process.env.STRIP) || 0], ...(process.env.STATUS ? { status: process.env.STATUS, done: process.env.STATUS === 'done', ...(process.env.STATUS === 'done' ? { status: 'idle' } : {}) } : {}) }
  demo.forEach((a, i) => o.drawImage(process.env.STRIP ? renderKey(stripOf, Number(process.env.T0 || 0) + i * Number(process.env.DT || 110), S) : renderKey(a, 1700, S), 10 + i * (S + 8), 10))
  fs.writeFileSync(process.env.PREVIEW, out.toBuffer('image/png'))
  process.exit(0)
}
server.listen(PORT, '127.0.0.1', () => log('listening on', PORT))
loadState()
for (const a of agents.values()) a.lastEvent ||= Date.now()
await refreshFlockAccounts()
for (const a of agents.values()) if (a.source === 'usage' && a.provider !== 'grok') {
  a.provider = 'claude'
  const dir = [...flockAccounts.byDir.keys()].find(d => accountOf(d).id === a.key.slice(6)) || path.join(HOME, '.claude')
  if (accountOf(dir).id === a.key.slice(6)) a.name = accountOf(dir).label
}
backfill(); sweep(); syncGrokUsage(); syncClaudeAccounts()
setInterval(() => { backfill(); sweep(); syncGrokUsage(); refreshFlockAccounts().then(syncClaudeAccounts) }, 5000)
setInterval(frame, 1000 / FPS)
setInterval(() => { if (!deck) connect().catch(e => log('connect failed', e.message)) }, 3000)
connect().catch(e => log('connect failed', e.message))
for (const sig of ['SIGINT', 'SIGTERM']) process.on(sig, async () => { try { await deck?.close() } catch {} process.exit(0) })
