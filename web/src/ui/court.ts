// The paper-ball game. Swipe through the ball to hit it: it keeps the speed and
// angle of your swipe, and a curved swipe puts spin on it so it bends in the
// air. It bounces off the side walls. Out of the top of your screen it flies
// to the device it was heading for (or a random other player), and comes out
// of your device on their screen, mirrored, as if you faced each other across
// a table. Let it fall off the bottom of your screen and that's a drop: the
// player who threw it to you scores, and the first to WIN points wins. On a
// phone, swinging the phone hits the ball too.
import type { GameEvent } from '../game.ts'
import { MAX_SPEED, MAX_SPIN, WIN } from '../game.ts'
import type { Peer } from '../session.ts'
import { buzz, play, unlock } from './feel.ts'
import { animate } from './motion.ts'
import { askForMotion, motionReady, watchSwing, type Swing } from './swing.ts'

export interface CourtEvents {
  send(e: GameEvent): void
  /** Other devices and where they stand along the top of this screen. */
  targets(): { peer: Peer; x: number; y: number }[]
  ballWith(dev: string | undefined, flash?: boolean): void
  opened(open: boolean): void
}

type State = 'serve' | 'play' | 'away' | 'down'

const CURVE = 0.32
const TRAIL = 5
const ACK_MS = 2500
const BEST = 'toss.best'

const $ = <T extends HTMLElement>(root: ParentNode, sel: string) => root.querySelector(sel) as T
const clamp = (n: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, n))

export class Court {
  private readonly el: HTMLElement
  private readonly ballEl: HTMLElement
  private readonly shadow: HTMLElement
  private readonly trail: HTMLElement[]
  private readonly on: CourtEvents
  private readonly me: string
  private open = false
  private state: State = 'away'
  private b: Ball = { x: 0, y: 0, vx: 0, vy: 0, spin: 0 }
  private angle = 0
  private squash = 0
  private bob = 0
  private rally = 0
  private best = 0
  private holder?: string
  /** Who threw the ball to this screen; they score if it's dropped here. */
  private lastFrom?: string
  private scores = new Map<string, number>()
  private stopSwing?: () => void
  private pending?: { to: string; timer: ReturnType<typeof setTimeout> }
  private samples: { t: number; x: number; y: number }[] = []
  private lastHit = 0
  /** Other devices with the game open. */
  private players = new Set<string>()
  private stop?: () => void
  private history: { x: number; y: number }[] = []
  private W = 0
  private H = 0
  private r = 26

  constructor(el: HTMLElement, me: string, on: CourtEvents) {
    this.el = el
    this.me = me
    this.on = on
    this.ballEl = $(el, '.ball')
    this.shadow = $(el, '.ball-shadow')
    this.trail = Array.from({ length: TRAIL }, () => {
      const t = document.createElement('i')
      t.className = 'trail'
      el.insertBefore(t, this.shadow)
      return t
    })
    try { this.best = Number(localStorage.getItem(BEST)) || 0 } catch { /* not stored */ }
    $(el, '.done').addEventListener('click', () => this.close())

    // Mouse users can hit without clicking: moving through the ball is a swipe.
    el.addEventListener('pointermove', (e) => this.track(e))
    el.addEventListener('pointerdown', (e) => {
      unlock()
      if (e.pointerType === 'touch') { askForMotion(); this.armSwing() }
      this.samples = []
      this.track(e)
    })
    addEventListener('resize', () => this.measure())
    addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.open) this.close() })
  }

  get isOpen() { return this.open }

  show() {
    if (this.open) return
    this.open = true
    this.el.hidden = false
    this.measure()
    this.on.opened(true)
    this.on.send({ t: 'in', score: this.scoreOf(this.me) })
    this.armSwing()
    this.board()
    if (this.holder && this.holder !== this.me) {
      this.await(this.holder)
    } else if (!this.on.targets().length) {
      this.serve()
    } else {
      // Give players already in a moment to say one of them has the ball; if not, it starts here.
      this.state = 'away'
      this.say('Joining', '')
      setTimeout(() => { if (this.open && this.state === 'away' && (!this.holder || this.holder === this.me)) this.serve() }, 700)
    }
    this.render()
    this.stop = animate((dt) => { this.step(dt); this.render(); return false })
  }

  close() {
    if (!this.open) return
    this.open = false
    this.stop?.()
    this.stopSwing?.()
    this.stopSwing = undefined
    this.el.hidden = true
    this.on.opened(false)
    // Leaving with the ball passes it, gently, to someone still playing.
    const next = [...this.players][Math.floor(Math.random() * this.players.size)]
    if ((this.state === 'play' || this.state === 'serve') && next) {
      this.on.send({ t: 'ball', to: next, vx: 0, vy: 0.45, spin: 0, rally: 0 })
      this.holder = next
    } else if (this.holder === this.me) {
      this.holder = undefined
    }
    this.state = 'away'
    this.on.send({ t: 'out' })
  }

  /** A game message from another device. */
  event(from: Peer, e: GameEvent) {
    if (e.t === 'in' || e.t === 'here') {
      this.players.add(from.dev)
      this.scores.set(from.dev, e.score)
      if (e.t === 'in' && this.open) this.on.send({ t: 'here', holding: this.holder === this.me, score: this.scoreOf(this.me) })
      if (e.t === 'here' && e.holding) this.yieldTo(from.dev)
      this.board()
      return
    }
    if (e.t === 'out') {
      this.players.delete(from.dev)
      this.scores.delete(from.dev)
      this.board()
      return
    }
    this.players.add(from.dev)
    if (e.t === 'ball') {
      if (e.to !== this.me) {
        this.holder = e.to
        this.on.ballWith(e.to)
        if (this.open) this.await(e.to)
        return
      }
      if (!this.open) this.show()
      this.catchFrom(from, e)
      return
    }
    if (e.t === 'got') {
      if (this.pending?.to === from.dev) { clearTimeout(this.pending.timer); this.pending = undefined }
      this.yieldTo(from.dev, true)
      return
    }
    // A miss: they serve next.
    this.noteRally(e.rally)
    this.yieldTo(from.dev)
    const won = this.point(e.by)
    this.say(won ?? `${from.name} dropped it`, e.by === this.me ? 'Your point' : `Rally ${e.rally}`)
  }

  /**
   * Someone else has the ball. If we were also waiting to serve (two people
   * opened the game at once), the smaller device id keeps it, so there is
   * only ever one ball.
   */
  private yieldTo(dev: string, flash = false) {
    if (this.state === 'serve' && this.holder === this.me && this.me < dev) return
    this.holder = dev
    this.on.ballWith(dev, flash)
    if (this.open) this.await(dev)
  }

  /** The device list changed: if whoever had the ball is gone, someone picks it up. */
  peersChanged() {
    const others = this.on.targets().map((t) => t.peer.dev)
    for (const p of this.players) if (!others.includes(p)) { this.players.delete(p); this.scores.delete(p) }
    this.board()
    if (!this.holder || this.holder === this.me || others.includes(this.holder)) return
    this.holder = undefined
    this.on.ballWith(undefined)
    // The player with the smallest device id serves, so exactly one ball comes back.
    if (this.open && [this.me, ...this.players].sort()[0] === this.me) this.serve()
  }

  // ---- states ----

  private serve() {
    this.state = 'serve'
    this.holder = this.me
    this.on.ballWith(undefined)
    this.b.x = this.W / 2
    this.b.y = this.H * 0.7
    this.b.vx = this.b.vy = this.b.spin = 0
    this.rally = 0
    this.lastFrom = undefined
    this.history = []
    const how = this.stopSwing ? 'Swipe the ball or swing your phone' : 'Swipe through the ball'
    this.say(this.on.targets().length ? 'Your serve' : 'Practice', how)
    this.el.classList.add('mine')
    // Tell the others, so two simultaneous serves settle on one ball.
    if (this.players.size) this.on.send({ t: 'here', holding: true, score: this.scoreOf(this.me) })
  }

  private await(dev: string) {
    if (this.state === 'play') return
    this.state = 'away'
    const name = this.on.targets().find((t) => t.peer.dev === dev)?.peer.name ?? 'another device'
    this.say(`${name} has the ball`, 'Get ready')
    this.el.classList.remove('mine')
  }

  private catchFrom(from: Peer, e: Extract<GameEvent, { t: 'ball' }>) {
    const src = this.on.targets().find((t) => t.peer.dev === from.dev)
    // Out of the sender's device, mirrored: their right is your left.
    this.b.x = src ? src.x : this.W / 2
    this.b.y = src ? src.y : -this.r
    this.b.vx = -e.vx * this.H
    this.b.vy = Math.abs(e.vy) * this.H
    this.b.spin = e.spin
    this.rally = e.rally
    this.lastFrom = from.dev
    this.state = 'play'
    this.holder = this.me
    this.history = []
    this.el.classList.add('mine')
    this.on.ballWith(undefined)
    this.on.send({ t: 'got', rally: this.rally })
    this.say(`Rally ${this.rally}`, '')
    play('catch')
    buzz(10)
  }

  private miss() {
    this.state = 'down'
    play('trash')
    buzz([20, 40, 20])
    this.noteRally(this.rally)
    const by = this.lastFrom
    if (this.on.targets().length) this.on.send({ t: 'miss', rally: this.rally, by })
    const won = this.point(by)
    this.say(won ?? 'Dropped it', by ? `Point to ${this.nameOf(by)}` : `Rally ${this.rally}`)
    this.rally = 0
    setTimeout(() => { if (this.open && this.state === 'down') this.serve() }, won ? 2400 : 1200)
  }

  /** The ball left the top of the screen: hand it to the device it was heading for. */
  private exit() {
    const targets = this.on.targets()
    // Where it would cross the row of devices, following its current heading.
    const reach = this.b.x + (this.b.vx / Math.max(1, Math.abs(this.b.vy))) * 70
    let best = targets[0]
    for (const t of targets) if (Math.abs(t.x - reach) < Math.abs(best!.x - reach)) best = t
    const aimed = best && Math.abs(best.x - reach) < 90
    // Not aimed at anyone: a random other player (anyone connected if nobody else has the game open).
    const pool = targets.filter((t) => this.players.has(t.peer.dev))
    const from = pool.length ? pool : targets
    const to = aimed ? best! : from[Math.floor(Math.random() * from.length)]!
    this.on.send({
      t: 'ball', to: to.peer.dev, rally: this.rally,
      vx: clamp(this.b.vx / this.H, -MAX_SPEED, MAX_SPEED), vy: clamp(this.b.vy / this.H, -MAX_SPEED, MAX_SPEED), spin: clamp(this.b.spin, -MAX_SPIN, MAX_SPIN),
    })
    this.holder = to.peer.dev
    this.on.ballWith(to.peer.dev, true)
    this.state = 'away'
    this.el.classList.remove('mine')
    this.say(`To ${to.peer.name}`, `Rally ${this.rally}`)
    play('throw')
    // If they never confirm (closed the tab, lost signal), the ball comes back here.
    if (this.pending) clearTimeout(this.pending.timer)
    this.pending = {
      to: to.peer.dev,
      timer: setTimeout(() => {
        this.pending = undefined
        if (this.open && this.holder === to.peer.dev) { this.say(`${to.peer.name} didn't catch it`, ''); this.serve() }
      }, ACK_MS),
    }
  }

  // ---- physics ----

  private step(dt: number) {
    if (this.state === 'serve') {
      this.bob += dt
      return
    }
    if (this.state !== 'play') return
    this.angle += (Math.hypot(this.b.vx, this.b.vy) / this.r) * dt * 20 + this.b.spin * dt * 60
    this.squash = Math.max(0, this.squash - dt * 4)
    const hit = advance(this.b, dt, this.W, this.H, this.r, this.on.targets().length === 0)
    if (hit === 'wall') {
      this.squash = 0.6
      play('land')
      buzz(6)
    } else if (hit === 'exit') {
      this.exit()
    } else if (hit === 'miss') {
      this.miss()
    }
  }

  /** Follows the pointer; a fast pass through the ball hits it. */
  private track(e: PointerEvent) {
    if (!this.open) return
    const rect = this.el.getBoundingClientRect()
    const p = { t: performance.now(), x: e.clientX - rect.left, y: e.clientY - rect.top }
    const prev = this.samples[this.samples.length - 1]
    this.samples.push(p)
    while (this.samples.length > 2 && p.t - this.samples[0]!.t > 100) this.samples.shift()
    if (!prev || (this.state !== 'play' && this.state !== 'serve') || p.t - this.lastHit < 140) return
    const reach = this.r + (e.pointerType === 'mouse' ? 10 : 24)
    if (segmentDistance(prev, p, { x: this.b.x, y: this.b.y }) > reach) return
    const a = this.samples[0]!
    const dt = Math.max(0.012, (p.t - a.t) / 1000)
    const vx = (p.x - a.x) / dt
    const vy = (p.y - a.y) / dt
    const speed = Math.hypot(vx, vy)
    if (speed < 220) return
    // A serve has to go up the table.
    if (this.state === 'serve' && vy > -80) return
    this.hit(vx / speed, vy / speed, speed, curl(this.samples))
  }

  /** A swing of the phone hits the ball up the table when it's on its way to you. */
  private swing(m: Swing) {
    const now = performance.now()
    if (now - this.lastHit < 300) return
    if (this.state !== 'serve' && !(this.state === 'play' && this.b.vy > 0 && this.b.y > this.H * 0.25)) return
    const side = clamp(m.side, -0.6, 0.6)
    this.hit(side, -Math.sqrt(1 - side * side), this.H * 1.4, -m.twist * 0.6)
  }

  private armSwing() {
    if (this.open && !this.stopSwing && motionReady()) this.stopSwing = watchSwing((m) => this.swing(m))
  }

  /** Sends the ball off in direction (dx, dy) at about `speed` px/s, with spin. */
  private hit(dx: number, dy: number, speed: number, spin: number) {
    // Faster as the rally grows, within limits that stay playable.
    const s = clamp(speed, this.H * 0.75, this.H * Math.min(MAX_SPEED, 1.6 + this.rally * 0.05))
    this.b.vx = dx * s
    this.b.vy = dy * s
    this.b.spin = clamp(spin, -MAX_SPIN, MAX_SPIN)
    this.state = 'play'
    this.lastHit = performance.now()
    this.rally++
    this.squash = 1
    this.say(`Rally ${this.rally}`, this.rally > this.best && this.best ? 'New best!' : '')
    play('throw')
    buzz(12)
  }

  // ---- drawing ----

  private measure() {
    const r = this.el.getBoundingClientRect()
    this.W = r.width
    this.H = r.height
    this.r = clamp(Math.min(r.width, r.height) * 0.055, 20, 34)
    this.el.style.setProperty('--r', `${this.r}px`)
  }

  private render() {
    const visible = this.state === 'play' || this.state === 'serve'
    this.ballEl.style.opacity = this.shadow.style.opacity = visible ? '1' : '0'
    if (!visible) { for (const t of this.trail) t.style.opacity = '0'; return }
    const y = this.state === 'serve' ? this.b.y + Math.sin(this.bob * 3) * 6 : this.b.y
    // Squash along the direction of travel right after a hit or a wall.
    const k = this.squash * 0.22
    const dir = Math.atan2(this.b.vy, this.b.vx)
    this.ballEl.style.transform = `translate3d(${(this.b.x - this.r).toFixed(1)}px,${(y - this.r).toFixed(1)}px,0) rotate(${dir.toFixed(3)}rad) scale(${1 + k},${1 - k}) rotate(${(this.angle * Math.PI / 180 - dir).toFixed(3)}rad)`
    this.shadow.style.transform = `translate3d(${(this.b.x - this.r + 8).toFixed(1)}px,${(y - this.r + 16).toFixed(1)}px,0)`
    this.history.unshift({ x: this.b.x, y })
    if (this.history.length > TRAIL * 2) this.history.length = TRAIL * 2
    const fast = Math.hypot(this.b.vx, this.b.vy) > this.H * 1.1
    this.trail.forEach((t, i) => {
      const h = this.history[(i + 1) * 2]
      t.style.opacity = h && fast ? String(0.22 - i * 0.04) : '0'
      if (h) t.style.transform = `translate3d(${(h.x - this.r).toFixed(1)}px,${(h.y - this.r).toFixed(1)}px,0) scale(${(1 - i * 0.12).toFixed(2)})`
    })
  }

  // ---- score ----

  private scoreOf(dev: string) { return this.scores.get(dev) ?? 0 }

  private nameOf(dev: string) {
    return dev === this.me ? 'you' : this.on.targets().find((t) => t.peer.dev === dev)?.peer.name ?? 'someone'
  }

  /** Gives `by` a point. Returns the headline if that won the game (and starts a new one). */
  private point(by: string | undefined) {
    if (!by) return undefined
    const n = this.scoreOf(by) + 1
    this.scores.set(by, n)
    let won: string | undefined
    if (n >= WIN) {
      won = by === this.me ? 'You win!' : `${this.nameOf(by)} wins`
      this.scores.clear()
      play(by === this.me ? 'catch' : 'land')
      buzz(by === this.me ? [30, 60, 30, 60, 60] : 30)
    }
    this.board()
    return won
  }

  /** The scoreboard: you and everyone else playing, first to WIN. */
  private board() {
    const el = $(this.el, '.board')
    el.textContent = ''
    if (!this.players.size) return
    for (const dev of [this.me, ...this.players]) {
      const b = document.createElement('b')
      if (dev === this.me) b.className = 'you'
      const name = document.createElement('span')
      name.textContent = dev === this.me ? 'You' : this.nameOf(dev)
      b.append(name, ` ${this.scoreOf(dev)}`)
      el.append(b)
    }
    const goal = document.createElement('small')
    goal.textContent = `First to ${WIN}`
    el.append(goal)
  }

  private noteRally(n: number) {
    if (n <= this.best) return
    this.best = n
    try { localStorage.setItem(BEST, String(n)) } catch { /* not stored */ }
  }

  private say(big: string, small: string) {
    $(this.el, '.call').textContent = big
    $(this.el, '.sub').textContent = small || (this.best ? `Best rally ${this.best}` : '')
  }
}

export interface Ball { x: number; y: number; vx: number; vy: number; spin: number }

/**
 * Moves the ball one step. Spin bends the path sideways (the Magnus effect)
 * and slowly wears off; side walls bounce. Returns what happened: it hit a
 * wall, left through the top (or bounced there when practising alone), or
 * fell off the bottom.
 */
export function advance(b: Ball, dt: number, W: number, H: number, r: number, solo: boolean): 'wall' | 'exit' | 'miss' | undefined {
  const ax = -b.vy * b.spin * CURVE
  const ay = b.vx * b.spin * CURVE
  b.vx += ax * dt
  b.vy += ay * dt
  b.spin *= 1 - 0.5 * dt
  const drag = 1 - 0.05 * dt
  b.vx *= drag
  b.vy *= drag
  b.x += b.vx * dt
  b.y += b.vy * dt
  if (b.x < r || b.x > W - r) {
    // Always away from the wall it touched, so it can never stick to it.
    b.vx = (b.x < r ? 1 : -1) * Math.abs(b.vx) * 0.9
    b.x = clamp(b.x, r, W - r)
    b.spin *= -0.6
    return 'wall'
  }
  if (b.y < -r && b.vy < 0) {
    if (!solo) return 'exit'
    b.y = -r
    b.vy = -b.vy * 0.92
    return 'wall'
  }
  if (b.y > H + r * 2 && b.vy > 0) return 'miss'
  return undefined
}

/** Distance from point c to the segment a→b. */
export function segmentDistance(a: { x: number; y: number }, b: { x: number; y: number }, c: { x: number; y: number }) {
  const dx = b.x - a.x
  const dy = b.y - a.y
  const len = dx * dx + dy * dy
  const t = len ? clamp(((c.x - a.x) * dx + (c.y - a.y) * dy) / len, 0, 1) : 0
  return Math.hypot(a.x + t * dx - c.x, a.y + t * dy - c.y)
}

/** How sharply a swipe was turning at its end, in radians per second: that becomes spin. */
export function curl(s: { t: number; x: number; y: number }[]) {
  if (s.length < 3) return 0
  const m = s[Math.floor(s.length / 2)]!
  const a = s[0]!
  const b = s[s.length - 1]!
  const a1 = Math.atan2(m.y - a.y, m.x - a.x)
  const a2 = Math.atan2(b.y - m.y, b.x - m.x)
  let d = a2 - a1
  if (d > Math.PI) d -= 2 * Math.PI
  if (d < -Math.PI) d += 2 * Math.PI
  return d / Math.max(0.03, (b.t - a.t) / 1000)
}
