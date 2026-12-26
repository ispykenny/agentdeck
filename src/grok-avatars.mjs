// Grok Bot avatars, drawn without screen capture.
// • Which avatar: each bot's avatarShape/avatarColor from Grok Bot's local cache, or, when the bot
//   never picked one, the default Grok derives from the bot's id (same hash, same lists).
// • What it looks like: the shape artwork Grok Bot ships for its menu-bar icon, read at runtime from the
//   installed app. Nothing from Grok Bot is bundled with AgentDeck.
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createRequire } from 'node:module'
import { createCanvas, loadImage } from '@napi-rs/canvas'

const require = createRequire(import.meta.url)
const asar = require('@electron/asar')

const APP_ASAR = '/Applications/Grok Bot.app/Contents/Resources/app.asar'
const CACHE_DIR = path.join(os.homedir(), 'Library/Application Support/Grok Bot/sand-client-persistence')

// Grok's palette (light appearance) and the lists its defaults are picked from.
const COLORS = { black: '#000000', brown: '#A27952', red: '#FF3E51', orange: '#FF781C', yellow: '#FFAF38', green: '#00C972',
  cyan: '#1CC3B0', blue: '#2A92FE', violet: '#A97EFE', magenta: '#FF5EB1', gray: '#959595' }
const DEFAULT_SHAPES = ['blob', 'cloud', 'square', 'sparkle', 'clover', 'heart', 'flower', 'teardrop', 'tablet', 'wedge', 'house', 'star', 'hex']
const DEFAULT_COLORS = ['brown', 'red', 'orange', 'yellow', 'green', 'cyan', 'blue', 'violet', 'magenta', 'gray']

const fnv1a = s => { let h = 0x811c9dc5; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return h >>> 0 }
const mix = s => { let t = fnv1a(s) | 0; t = Math.imul(t ^ t >>> 16, 73244475); t = Math.imul(t ^ t >>> 13, 0xc2b2ae35); return (t ^ t >>> 16) >>> 0 }
const mulberry = seed => { let t = seed >>> 0; t = t + 0x6d2b79f5 | 0; let e = Math.imul(t ^ t >>> 15, 1 | t); e = e + Math.imul(e ^ e >>> 7, 61 | e) ^ e; return ((e ^ e >>> 14) >>> 0) / 4294967296 }
export const defaultShape = id => DEFAULT_SHAPES[mix(id) % DEFAULT_SHAPES.length]
export const defaultColor = id => DEFAULT_COLORS[Math.floor(mulberry(fnv1a(id)) * DEFAULT_COLORS.length)]

// name → { id, shape, color }, re-read when Grok's cache changes. Only these fields are kept.
let bots = new Map(), stamp = '', usage = null
export function grokUsage() { grokBotAvatars(); return usage }
export function grokBotAvatars() {
  let files = []
  try { files = fs.readdirSync(CACHE_DIR).filter(f => f.endsWith('.kblob')).map(f => path.join(CACHE_DIR, f)) } catch { return bots }
  const s = files.map(f => { try { return f + fs.statSync(f).mtimeMs } catch { return '' } }).join('|')
  if (s === stamp) return bots
  stamp = s
  const found = new Map()
  usage = null
  for (const f of files) {
    let text
    try { text = fs.readFileSync(f, 'utf8') } catch { continue }
    // the plan's usage, as Grok Bot last read it: only the percentage, reset time and plan name are kept
    const u = text.indexOf('"percentUsed"')
    if (u >= 0) {
      try {
        const line = text.slice(text.lastIndexOf('\n', u) + 1, (text.indexOf('\n', u) + 1 || text.length + 1) - 1)
        const o = JSON.parse(line)
        const r = o?.value?.reading, x = r?.usage
        if (Number.isFinite(x?.percentUsed) && (!usage || r.readAtMs > usage.readAt))
          usage = { pct: x.percentUsed, resetsAt: x.nextResetMs || 0, plan: x.unifiedPlanName || '', readAt: r.readAtMs || 0 }
      } catch {}
    }
    for (const m of text.matchAll(/"avatarShape"/g)) {
      const obj = enclosingObject(text, m.index)
      if (!obj?.id || !obj.name) continue
      found.set(obj.name, {
        id: obj.id,
        shape: obj.avatarShape || defaultShape(obj.id),
        color: COLORS[obj.avatarColor] ? obj.avatarColor : defaultColor(obj.id),
      })
    }
  }
  bots = found
  return bots
}
function enclosingObject(text, at) {
  let i = at, depth = 0
  while (i > 0) { i--; if (text[i] === '}') depth++; else if (text[i] === '{') { if (!depth) break; depth-- } }
  let j = at; depth = 0
  for (; j < text.length; j++) { if (text[j] === '{') depth++; else if (text[j] === '}') { if (!depth) break; depth-- } }
  try { const o = JSON.parse(text.slice(i, j + 1)); return { id: o.id, name: o.name, avatarShape: o.avatarShape, avatarColor: o.avatarColor } } catch { return null }
}

// ---------- the character ----------
// Grok's shape art is a silhouette with the eyes cut out as holes. AgentDeck fills the holes to get
// the body, finds where the eyes are, and draws its own eyes on top so they can blink, look around
// and change expression. The motion is AgentDeck's own.
const shapes = new Map() // shape → { body: canvas (alpha mask), eyes: [{ x, y, w, h, angle }] } in 0..1 units
export async function loadShape(shape) {
  if (shapes.has(shape)) return shapes.get(shape)
  shapes.set(shape, null)
  try {
    const img = await loadImage(asar.extractFile(APP_ASAR, `dist/electron-main/menubar-tray/assets/bot-${shape}@2x.png`))
    const W = img.width, H = img.height
    const c = createCanvas(W, H), x = c.getContext('2d')
    x.drawImage(img, 0, 0)
    const data = x.getImageData(0, 0, W, H), d = data.data
    const solid = i => d[i * 4 + 3] > 110
    // transparent pixels reachable from the border are outside; the rest are the eye holes
    const outside = new Uint8Array(W * H), stack = []
    for (let i = 0; i < W; i++) stack.push(i, (H - 1) * W + i)
    for (let j = 0; j < H; j++) stack.push(j * W, j * W + W - 1)
    while (stack.length) {
      const i = stack.pop()
      if (outside[i] || solid(i)) continue
      outside[i] = 1
      const px = i % W, py = (i / W) | 0
      if (px > 0) stack.push(i - 1); if (px < W - 1) stack.push(i + 1)
      if (py > 0) stack.push(i - W); if (py < H - 1) stack.push(i + W)
    }
    const holes = []
    for (let i = 0; i < W * H; i++) if (!outside[i] && !solid(i)) holes.push(i)
    // body mask: silhouette with the holes filled
    for (const i of holes) d[i * 4 + 3] = 255
    for (let i = 0; i < W * H; i++) { d[i * 4] = d[i * 4 + 1] = d[i * 4 + 2] = 255 }
    x.putImageData(data, 0, 0)
    shapes.set(shape, { body: c, eyes: eyesFrom(holes, W, H) })
  } catch {}
  return shapes.get(shape)
}
// Split the hole pixels into a left and a right eye and fit a tilted capsule to each.
function eyesFrom(holes, W, H) {
  if (holes.length < 4) return [{ x: 0.4, y: 0.42, w: 0.07, h: 0.16, angle: -0.35 }, { x: 0.58, y: 0.42, w: 0.07, h: 0.16, angle: -0.35 }]
  const pts = holes.map(i => [(i % W + 0.5) / W, (((i / W) | 0) + 0.5) / H])
  const mid = pts.reduce((s, p) => s + p[0], 0) / pts.length
  const eyes = [pts.filter(p => p[0] < mid), pts.filter(p => p[0] >= mid)].map(g => {
    const n = g.length || 1, mx = g.reduce((s, p) => s + p[0], 0) / n, my = g.reduce((s, p) => s + p[1], 0) / n
    let xx = 0, yy = 0, xy = 0
    for (const [px, py] of g) { xx += (px - mx) ** 2; yy += (py - my) ** 2; xy += (px - mx) * (py - my) }
    xx /= n; yy /= n; xy /= n
    const angle = 0.5 * Math.atan2(2 * xy, yy - xx) // tilt of the long (vertical-ish) axis
    const tr = xx + yy, det = xx * yy - xy * xy, l1 = tr / 2 + Math.sqrt(Math.max(0, tr * tr / 4 - det)), l2 = Math.max(1e-5, tr - l1)
    return { x: mx, y: my, h: Math.max(0.13, Math.sqrt(l1) * 3.6), w: Math.max(0.06, Math.sqrt(l2) * 3.4), angle: -angle }
  })
  // the eyes merged into one hole (small shapes): place two eyes side by side around it
  if (eyes[1].x - eyes[0].x < 0.09) {
    const cx = (eyes[0].x + eyes[1].x) / 2, cy = (eyes[0].y + eyes[1].y) / 2, a = (eyes[0].angle + eyes[1].angle) / 2
    return [-1, 1].map(k => ({ x: cx + k * 0.065, y: cy, w: 0.06, h: 0.13, angle: a }))
  }
  return eyes
}

const hash01 = (s, k) => (fnv1a(s + ':' + k) % 10000) / 10000
const ease = p => p < 0 ? 0 : p > 1 ? 1 : p * p * (3 - 2 * p)

// Where the character is at time t (seconds). Rounded, so unchanged poses can skip a redraw.
export function botPose(seed, t, status, done) {
  const P = { dy: 0, sx: 1, sy: 1, rot: 0, gx: 0, gy: 0, open: 1, eye: 1, happy: false }
  // blink: every 3.5–6s per bot, 140ms
  const period = 3.5 + 2.5 * hash01(seed, 'blink'), bt = (t + period * hash01(seed, 'phase')) % period
  if (bt < 0.14) P.open = Math.abs(bt / 0.07 - 1)
  // glance: a new direction every 4–7s, eased over 0.25s. Idle keys redraw only on these changes,
  // so calmer idle bots keep a deck full of them cheap.
  const gp = 4 + 3 * hash01(seed, 'gaze'), gi = Math.floor(t / gp), gt = (t % gp) / 0.25
  const dir = k => [hash01(seed, 'gx' + k) * 2 - 1, hash01(seed, 'gy' + k) * 2 - 1]
  const [ax, ay] = dir(gi - 1), [bx, by] = dir(gi), e = ease(gt)
  P.gx = (ax + (bx - ax) * e) * 0.6; P.gy = (ay + (by - ay) * e) * 0.35
  if (status === 'working') {
    // reading: eyes sweep left to right and snap back, a small busy bounce
    const r = (t * 0.9) % 1
    P.gx = r < 0.8 ? -0.8 + 2 * r : 0.8 - (r - 0.8) * 8; P.gy = 0.45
    const b = Math.abs(Math.sin(t * Math.PI * 2.2))
    P.dy = -b * 0.07; P.sy = 1 - 0.06 * (1 - b); P.sx = 1 + 0.06 * (1 - b)
    P.rot = P.gx * 0.07 // leans into what it's reading
  } else if (status === 'attention') {
    // wide eyes on you, wobble, a hop now and then
    P.gx = 0; P.gy = -0.1; P.eye = 1.25; P.open = 1
    P.rot = Math.sin(t * 8) * 0.12
    const h = (t % 1.4) / 0.35
    if (h < 1) P.dy = -Math.sin(h * Math.PI) * 0.12
  } else if (done) {
    P.happy = true; P.gx = 0; P.gy = 0 // a still, happy face
  }
  for (const k of ['dy', 'sx', 'sy', 'rot', 'gx', 'gy', 'open', 'eye']) P[k] = Math.round(P[k] * 50) / 50
  return P
}

// Draws the character with its floor at (cx, floorY), `size` wide.
export function drawBot(x, shape, color, cx, floorY, size, pose) {
  const S = shapes.get(shape)
  if (S === undefined) { loadShape(shape); return false }
  if (!S) return false
  const col = COLORS[color] || COLORS.black
  // tint the body (cached per colour)
  S.tinted ||= new Map()
  let body = S.tinted.get(col)
  if (!body) {
    const W = S.body.width, c = createCanvas(W * 4, W * 4), b = c.getContext('2d')
    b.imageSmoothingQuality = 'high'; b.drawImage(S.body, 0, 0, c.width, c.height)
    b.globalCompositeOperation = 'source-in'; b.fillStyle = col; b.fillRect(0, 0, c.width, c.height)
    // soft light from the top left, so it reads as a rounded body
    b.globalCompositeOperation = 'source-atop'
    const g = b.createRadialGradient(c.width * 0.32, c.height * 0.26, 0, c.width * 0.45, c.height * 0.45, c.width * 0.75)
    g.addColorStop(0, 'rgba(255,255,255,0.28)'); g.addColorStop(0.55, 'rgba(255,255,255,0)'); g.addColorStop(1, 'rgba(0,0,0,0.16)')
    b.fillStyle = g; b.fillRect(0, 0, c.width, c.height)
    body = c; S.tinted.set(col, body)
  }
  x.save()
  x.translate(cx, floorY + pose.dy * size)
  x.rotate(pose.rot); x.scale(pose.sx, pose.sy)
  x.translate(-size / 2, -size)
  x.imageSmoothingQuality = 'high'
  x.drawImage(body, 0, 0, size, size)
  // eyes
  const eyeCol = color === 'black' || color === 'brown' ? '#FFFFFF' : 'rgba(255,255,255,0.95)'
  for (const e of S.eyes) {
    const ex = (e.x + pose.gx * 0.085) * size, ey = (e.y + pose.gy * 0.08) * size
    const w = e.w * size * pose.eye * 1.3, h = e.h * size * pose.eye * 1.3
    x.save(); x.translate(ex, ey); x.rotate(e.angle)
    if (pose.happy) { // ^ ^
      x.strokeStyle = eyeCol; x.lineWidth = Math.max(w * 0.9, size * 0.055); x.lineCap = 'round'
      x.beginPath(); x.arc(0, h * 0.22, h * 0.36, Math.PI * 1.15, Math.PI * 1.85); x.stroke()
    } else {
      const hh = Math.max(w, h * pose.open)
      x.fillStyle = eyeCol; x.beginPath(); x.roundRect(-w / 2, -hh / 2, w, hh, w / 2); x.fill()
    }
    x.restore()
  }
  x.restore()
  return true
}

// A bot's avatar as an image: Grok's shape silhouette filled with the bot's colour. The eye highlights
// are cut out of the silhouette, so they show the light tile behind them, as in Grok's sidebar.
const art = new Map()
export async function avatarImage(shape, color) {
  const key = shape + '/' + color
  if (art.has(key)) return art.get(key)
  art.set(key, null) // loading (or unavailable)
  try {
    const png = asar.extractFile(APP_ASAR, `dist/electron-main/menubar-tray/assets/bot-${shape}@2x.png`)
    const img = await loadImage(png)
    const c = createCanvas(img.width, img.height), x = c.getContext('2d')
    x.drawImage(img, 0, 0)
    x.globalCompositeOperation = 'source-in'; x.fillStyle = COLORS[color] || COLORS.black; x.fillRect(0, 0, c.width, c.height)
    art.set(key, c)
  } catch {}
  return art.get(key)
}
export const grokInstalled = () => fs.existsSync(APP_ASAR)
// For synchronous rendering: the image if it's ready, else null (and start loading it).
export function avatarCached(shape, color) {
  const key = shape + '/' + color
  if (!art.has(key)) avatarImage(shape, color)
  return art.get(key) || null
}
