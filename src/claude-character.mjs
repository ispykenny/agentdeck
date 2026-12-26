// The Claude character from Flappy Claude, drawn in 2D from the same geometry: a rounded clay body
// (8 × 5 units) with ink eyes and blush cheeks, rounded arms on pivots at the sides, four little legs,
// and the game's 3-step toon shading. It dances while its agent works, flaps for attention, blinks
// when idle and squints happily when done.
const INK = '#2A1A14'
const BLUSH = 'rgba(255,156,156,0.85)'
export const DEFAULT_COLOR = '#E0805F' // the game's "clay"

// geometry in model units (U), y up, origin at the body's centre
const BODY = { w: 8, h: 5, r: 0.6 }
const EYE = { x: 2.4, y: 0.7, w: 1, h: 2, r: 0.2 }
const CHEEK = { x: 3, y: -0.9, w: 1.3, h: 0.6 }
const ARM = { px: 4, py: -0.2, off: 0.9, w: 2, h: 1.3, r: 0.4 }
const LEG = { xs: [-3, -1.2, 1.2, 3], py: -2.3, w: 1, len: 2, r: 0.3 }
export const EXTENT = { w: 11.8, top: 2.5, bottom: -4.3 } // incl. arms and legs at rest

const hash01 = (s, k) => { let h = 0x811c9dc5; s = s + ':' + k; for (let i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619) } return (h >>> 0) / 4294967296 }
const r2 = v => Math.round(v * 40) / 40

// Pose at time t (seconds). Rounded, so an unchanged pose can skip a redraw.
export function claudePose(seed, t, status, done) {
  // arms: positive swings down, negative up. legs: kick angle (swings toward you); lift: raises a leg.
  const p = { dx: 0, dy: 0, tilt: 0, squash: 0, armL: 0, armR: 0, legs: [0, 0, 0, 0], lift: [0, 0, 0, 0],
    eyeY: 1, eyeScale: 1, happy: false, look: 0 }
  if (status === 'working') {
    // a happy little dance at 120 bpm: sway side to side with a bounce on every beat, disco arms
    // (one up, one down, swapping each beat), stepping feet, and ^ ^ eyes through half of each bar
    const beat = t * 2, ph = beat % 1, side = Math.sin(beat * Math.PI) // -1..1, a full sway every 2 beats
    const bounce = Math.sin(ph * Math.PI) // 0 → 1 → 0 within a beat
    p.dx = side * 0.7
    p.tilt = side * 0.16
    p.dy = bounce * 0.55
    p.squash = (bounce - 0.5) * 0.18 // stretch at the top, squash on landing
    p.armL = side > 0 ? -1.25 * side : 0.45 * -side
    p.armR = side < 0 ? -1.25 * -side : 0.45 * side
    const step = Math.max(0, side), step2 = Math.max(0, -side)
    p.lift = [step2, step, step2, step].map(v => v * 0.55)
    p.happy = (beat % 4) < 2
    p.look = side
  } else if (status === 'attention') {
    // frantic flapping and a hop: "over here!"
    p.armL = p.armR = Math.sin(t * Math.PI * 2 * 5) * 1.1
    const h = t % 0.9 / 0.3
    if (h < 1) { p.dy = Math.sin(h * Math.PI) * 0.9; p.squash = 0.1 * Math.sin(h * Math.PI) }
    p.eyeScale = 1.15
  } else if (done) {
    p.happy = true; p.armL = p.armR = -0.35 // arms a little up, happy squint
  }
  // the game's blink: every 1.5–4.5s, 0.12s, eyes squeeze to 12%
  if (!p.happy) {
    const period = 1.5 + 3 * hash01(seed, 'blink'), b = (t + period * hash01(seed, 'phase')) % period
    if (b < 0.12) p.eyeY = 0.12
  }
  for (const k of ['dx', 'dy', 'tilt', 'squash', 'armL', 'armR', 'eyeY', 'eyeScale', 'look']) p[k] = r2(p[k])
  p.legs = p.legs.map(r2); p.lift = p.lift.map(r2)
  return p
}

const shade = (hex, f) => {
  const n = parseInt(hex.slice(1), 16), c = [n >> 16, n >> 8 & 255, n & 255].map(v => Math.max(0, Math.min(255, Math.round(v * f))))
  return `rgb(${c.join(',')})`
}

// Toon-shaded rounded box: lit colour, a hard shadow band along the bottom, a soft highlight at the top.
function toonBox(x, cx, cy, w, h, r, color, leg = false) {
  x.save()
  x.beginPath(); x.roundRect(cx - w / 2, cy - h / 2, w, h, r); x.clip()
  x.fillStyle = color; x.fillRect(cx - w / 2, cy - h / 2, w, h)
  x.fillStyle = shade(color, 0.84) // ramp step 215/255
  if (leg) x.fillRect(cx, cy - h / 2, w, h) // legs: shadow on one side, so they don't read as dark stubs
  else x.fillRect(cx - w / 2, cy + h * 0.2, w, h)
  x.fillStyle = shade(color, 1.08); x.fillRect(cx - w / 2, cy - h / 2, w, h * 0.16)
  x.restore()
}

// Draws the character standing over (cx, floorY), `width` pixels wide at rest.
export function drawClaude(x, cx, floorY, width, color, pose) {
  const u = width / EXTENT.w
  const col = color || DEFAULT_COLOR
  x.save()
  // model space: origin at body centre, y up → canvas
  const bodyCy = floorY + EXTENT.bottom * u - pose.dy * u
  x.translate(cx + (pose.dx || 0) * u, bodyCy)
  x.rotate(pose.tilt || 0)
  const s = Math.max(-0.35, Math.min(0.35, pose.squash))
  x.scale(1 - s * 0.5, 1 + s) // squash & stretch, as in the game
  const X = v => v * u, Y = v => -v * u

  // legs (behind the body); a kicking leg swings toward the camera and looks shorter
  LEG.xs.forEach((lx, i) => {
    const lift = pose.lift?.[i] || 0
    const len = LEG.len * Math.max(0.55, Math.cos(pose.legs[i])) * (1 - lift * 0.45)
    toonBox(x, X(lx), Y(LEG.py - len / 2), LEG.w * u, len * u, LEG.r * u, col, true)
  })
  // arms on their pivots
  for (const sx of [-1, 1]) {
    x.save()
    x.translate(X(sx * ARM.px), Y(ARM.py))
    x.rotate(sx * (sx < 0 ? pose.armL : pose.armR)) // positive swings the arm down
    toonBox(x, X(sx * ARM.off), 0, ARM.w * u, ARM.h * u, ARM.r * u, col)
    x.restore()
  }
  // body
  toonBox(x, 0, 0, BODY.w * u, BODY.h * u, BODY.r * u, col)
  // cheeks
  x.fillStyle = BLUSH
  for (const sx of [-1, 1]) {
    x.beginPath(); x.roundRect(X(sx * CHEEK.x) - CHEEK.w * u / 2, Y(CHEEK.y) - CHEEK.h * u / 2, CHEEK.w * u, CHEEK.h * u, CHEEK.h * u / 2); x.fill()
  }
  // eyes
  x.fillStyle = x.strokeStyle = INK
  for (const sx of [-1, 1]) {
    const ex = X(sx * EYE.x + (pose.look || 0) * 0.35), ey = Y(EYE.y)
    if (pose.happy) { // the game's "happy" eyes: a chevron ^
      x.lineWidth = 0.42 * u; x.lineCap = 'round'
      x.beginPath(); x.moveTo(ex - 0.6 * u, ey + 0.25 * u); x.lineTo(ex, ey - 0.35 * u); x.lineTo(ex + 0.6 * u, ey + 0.25 * u); x.stroke()
    } else {
      const w = EYE.w * u * pose.eyeScale, h = Math.max(0.25 * u, EYE.h * u * pose.eyeScale * pose.eyeY)
      x.beginPath(); x.roundRect(ex - w / 2, ey - h / 2, w, h, EYE.r * u); x.fill()
    }
  }
  x.restore()
}
