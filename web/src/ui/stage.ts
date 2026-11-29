// The desk: your other devices stand along the far edge, picked files sit in
// your hand at the bottom, and everything that arrives slides to a stop in the
// middle. Throws are ballistic with gentle homing; landings slide with friction.
import type { Peer } from '../session.ts'
import type { Fling, Offer, Preview } from '../transfer.ts'
import { Card } from './card.ts'
import { reducedMotion } from './motion.ts'

export interface HandItem { file: File; preview?: Preview; card?: Card }

export interface StageEvents {
  /** A card reached a device: start sending. Returns the transfer id. */
  thrown(peer: Peer, item: HandItem, fling: Fling): string
  open(tid: string): void
  noDevices(): void
  handChanged(count: number): void
}

interface Device {
  peer: Peer
  el: HTMLButtonElement
  shot: HTMLImageElement
  fill: HTMLElement
  name: HTMLElement
  x: number
  y: number
  active: Set<string>
  clear?: ReturnType<typeof setTimeout>
}
interface Landed { card: Card; dx: number; dy: number; r: number }

const MIN_FLICK = 600 // px/s
const MAX_PILE = 24
const SLOT = 128
const ROW = 118
const clamp = (n: number, m: number) => Math.max(-m, Math.min(m, n))

export class Stage {
  private readonly root: HTMLElement
  private readonly layer: HTMLElement
  private readonly shelf: HTMLElement
  private readonly on: StageEvents
  private devices = new Map<string, Device>()
  private hand: HandItem[] = []
  private pile: Landed[] = []
  private incoming = new Map<string, { card: Card; land: Landed }>()
  private outgoing = new Map<string, Device>()
  private W = 0
  private H = 0
  private cw = 150
  private handAt = { x: 0, y: 0 }
  private pileAt = { x: 0, y: 0 }

  constructor(root: HTMLElement, on: StageEvents) {
    this.root = root
    this.on = on
    this.layer = root.querySelector('.cards')!
    this.shelf = root.querySelector('.devices')!
    addEventListener('resize', () => this.layout())
    this.layout()
  }

  // ---- geometry ----

  private layout() {
    const r = this.root.getBoundingClientRect()
    this.W = r.width
    this.H = r.height
    this.cw = Math.round(Math.max(118, Math.min(200, this.W * 0.38, this.H * 0.21)))
    const ch = this.cw * 1.25
    // Room under the hand for the hint and its two buttons.
    this.handAt = { x: this.W / 2, y: this.H - ch / 2 - 104 }
    const top = this.devicesBottom()
    this.pileAt = { x: this.W / 2, y: Math.max(top + ch / 2, (top + this.handAt.y - ch / 2) / 2) }
    const css = this.root.style
    css.setProperty('--cw', `${this.cw}px`)
    css.setProperty('--ch', `${ch}px`)
    css.setProperty('--hand-x', `${this.handAt.x}px`)
    css.setProperty('--hand-y', `${this.handAt.y}px`)
    this.placeDevices()
    for (const h of this.hand) h.card!.size(this.cw)
    this.placeHand(false)
    for (const l of this.pile) {
      l.card.size(this.cw)
      l.card.place({ x: this.pileAt.x + l.dx * this.cw, y: this.pileAt.y + l.dy * this.cw, r: l.r })
    }
  }

  private perRow() { return Math.max(2, Math.min(6, Math.floor((this.W - 24) / SLOT))) }
  private devicesBottom() { return 20 + Math.max(1, Math.ceil(this.devices.size / this.perRow())) * ROW }

  private placeDevices() {
    const list = [...this.devices.values()]
    const per = this.perRow()
    list.forEach((d, i) => {
      const row = Math.floor(i / per)
      const inRow = Math.min(per, list.length - row * per)
      const col = i % per
      d.x = this.W / 2 + (col - (inRow - 1) / 2) * SLOT
      d.y = 52 + row * ROW
      d.el.style.transform = `translate3d(${d.x - SLOT / 2}px,${d.y - 52}px,0)`
    })
  }

  // ---- devices ----

  setPeers(peers: Peer[]) {
    const seen = new Set<string>()
    const label = labels(peers)
    peers.forEach((peer, i) => {
      seen.add(peer.dev)
      let d = this.devices.get(peer.dev)
      if (!d) {
        d = this.makeDevice(peer)
        d.el.style.animationDelay = `${i * 70}ms`
        this.devices.set(peer.dev, d)
      }
      d.peer = peer
      d.el.classList.remove('phone', 'tablet', 'laptop', 'desktop')
      d.el.classList.add(peer.kind)
      d.name.textContent = label.get(peer)!
      d.el.setAttribute('aria-label', `Send to ${label.get(peer)}`)
      d.el.title = peer.direct ? 'Connected directly' : 'Connected through the relay (encrypted)'
    })
    for (const [dev, d] of this.devices) {
      if (seen.has(dev)) continue
      d.el.classList.add('gone')
      setTimeout(() => d.el.remove(), 400)
      this.devices.delete(dev)
    }
    this.root.classList.toggle('alone', this.devices.size === 0)
    this.layout()
  }

  private makeDevice(peer: Peer): Device {
    const el = document.createElement('button')
    el.type = 'button'
    el.className = 'device'
    el.innerHTML = '<span class="body"><span class="screen"><img class="shot" alt=""><span class="fill"></span></span></span><span class="name"></span>'
    const d: Device = {
      peer, el, x: this.W / 2, y: 52, active: new Set(),
      shot: el.querySelector('.shot') as HTMLImageElement,
      fill: el.querySelector('.fill') as HTMLElement,
      name: el.querySelector('.name') as HTMLElement,
    }
    el.addEventListener('click', () => this.throwAll(d))
    this.shelf.appendChild(el)
    return d
  }

  /** The device's screen lights up with what just went in or came out. */
  private flash(d: Device, thumb?: string) {
    clearTimeout(d.clear)
    if (thumb) d.shot.src = thumb
    d.el.classList.toggle('has-shot', !!thumb)
    d.el.classList.remove('catch')
    void d.el.offsetWidth
    d.el.classList.add('catch', 'lit')
    d.clear = setTimeout(() => { if (!d.active.size) d.el.classList.remove('lit') }, 1800)
  }

  private setAim(d: Device | undefined) {
    for (const q of this.devices.values()) q.el.classList.toggle('aim', q === d)
  }

  // ---- hand ----

  addToHand(items: HandItem[]) {
    for (const it of items) {
      it.card = new Card(this.layer, this.cw, it.file.name, it.preview?.thumb, it.preview?.ratio)
      // New prints slide up from below the edge of the screen.
      it.card.place({ x: this.handAt.x + (Math.random() - 0.5) * 60, y: this.H + it.card.h, r: (Math.random() - 0.5) * 24, lift: 0.8 })
      this.hand.unshift(it)
    }
    this.placeHand(true)
  }

  clearHand() {
    for (const h of this.hand) {
      const c = h.card!
      c.el.classList.remove('top')
      c.moveTo({ y: this.H + c.h, r: c.pose.r + (Math.random() - 0.5) * 30, lift: 0.4 }, { y: [90, 1] }, () => c.remove())
    }
    this.hand = []
    this.placeHand(true)
  }

  private placeHand(animated: boolean) {
    const fan = [[0, 0, 0], [-10, 6, -5], [9, 10, 4], [-5, 15, -8]]
    this.hand.forEach((h, i) => {
      const c = h.card!
      const [dx, dy, r] = fan[Math.min(i, 3)]!
      const pose = { x: this.handAt.x + dx, y: this.handAt.y + dy, r, s: 1 - Math.min(i, 3) * 0.02, lift: 0, tx: 0, ty: 0 }
      c.el.style.zIndex = String(200 - i)
      c.el.style.visibility = i > 3 ? 'hidden' : ''
      c.el.classList.toggle('top', i === 0)
      c.el.tabIndex = i === 0 ? 0 : -1
      c.el.setAttribute('role', i === 0 ? 'button' : 'presentation')
      if (i === 0) {
        c.el.setAttribute('aria-label', `${h.file.name}. Flick it toward a device to send it, or choose a device.`)
        this.bindDrag(h)
      }
      if (animated && !reducedMotion()) c.moveTo(pose, { x: [190, 0.8], y: [190, 0.8], r: [160, 0.72], s: [240, 0.8], lift: [110, 1], tx: [220, 0.62], ty: [220, 0.62] })
      else c.place(pose)
    })
    this.root.classList.toggle('holding', this.hand.length > 0)
    this.on.handChanged(this.hand.length)
  }

  private bindDrag(item: HandItem) {
    const c = item.card!
    const el = c.el as HTMLElement & { tossBound?: boolean }
    if (el.tossBound) return
    el.tossBound = true
    let samples: { t: number; x: number; y: number }[] = []
    let grab = { x: 0, y: 0 }
    let origin = { x: 0, y: 0 }
    let active = -1

    const local = (e: PointerEvent) => {
      const r = this.root.getBoundingClientRect()
      return { x: e.clientX - r.left, y: e.clientY - r.top }
    }
    const velocity = (p: { x: number; y: number }, now: number) => {
      const a = samples[0] ?? { t: now - 16, ...p }
      const dt = Math.max(0.012, (now - a.t) / 1000)
      return { x: (p.x - a.x) / dt, y: (p.y - a.y) / dt }
    }

    el.addEventListener('pointerdown', (e) => {
      if (this.hand[0] !== item || active !== -1 || (e.pointerType === 'mouse' && e.button !== 0)) return
      e.preventDefault()
      active = e.pointerId
      try { el.setPointerCapture(e.pointerId) } catch { /* pointer already gone */ }
      const p = local(e)
      const pose = c.pose
      grab = { x: p.x - pose.x, y: p.y - pose.y }
      origin = p
      samples = [{ t: performance.now(), ...p }]
      const { s, lift, r, tx, ty } = c.sp
      s.target = 1.05; s.k = 320; s.z = 0.7
      lift.target = 1; lift.k = 260; lift.z = 0.9
      r.k = 170; r.z = 0.7
      // Drag owns x/y; the rest keeps springing every frame.
      c.run((dt) => { s.step(dt); lift.step(dt); r.step(dt); tx.step(dt); ty.step(dt); return false })
      el.classList.add('held')
      this.root.classList.add('lifting')
    })

    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== active) return
      const p = local(e)
      const now = performance.now()
      samples.push({ t: now, ...p })
      while (samples.length > 2 && now - samples[0]!.t > 90) samples.shift()
      const v = velocity(p, now)
      c.sp.x.set(p.x - grab.x)
      c.sp.y.set(p.y - grab.y)
      // Held off-centre, the print swings around your finger like real paper;
      // it also leans into the motion in 3D.
      c.sp.r.target = clamp((grab.x * v.y - grab.y * v.x) * 0.00028, 26)
      c.sp.tx.target = clamp(v.x * 0.016, 22)
      c.sp.ty.target = clamp(-v.y * 0.016, 22)
      const drift = { x: p.x - origin.x, y: p.y - origin.y }
      this.setAim(Math.hypot(drift.x, drift.y) > 28 ? this.aim(c.pose, drift) : undefined)
    })

    const release = (e: PointerEvent) => {
      if (e.pointerId !== active) return
      active = -1
      el.classList.remove('held')
      this.root.classList.remove('lifting')
      this.setAim(undefined)
      const p = local(e)
      const v = velocity(p, performance.now())
      const speed = Math.hypot(v.x, v.y)
      const target = speed > MIN_FLICK ? this.aim(c.pose, v) : undefined
      if (target) return this.fly(item, target, v)
      const moved = Math.hypot(p.x - origin.x, p.y - origin.y)
      if (this.devices.size === 0 && (speed > MIN_FLICK || moved < 6)) this.on.noDevices()
      this.placeHand(true)
    }
    el.addEventListener('pointerup', release)
    el.addEventListener('pointercancel', release)
    el.addEventListener('keydown', (e) => {
      if ((e.key === 'Enter' || e.key === ' ') && this.hand[0] === item) {
        e.preventDefault()
        const first = this.devices.values().next().value as Device | undefined
        if (first) first.el.focus()
        else this.on.noDevices()
      }
    })
  }

  /** The device a motion points at: smallest angle between the motion and the device. */
  private aim(from: { x: number; y: number }, v: { x: number; y: number }): Device | undefined {
    const limit = this.devices.size === 1 ? 75 : 40
    let best: Device | undefined
    let bestAngle = limit
    const sv = Math.hypot(v.x, v.y) || 1
    for (const d of this.devices.values()) {
      const dx = d.x - from.x
      const dy = d.y - from.y
      const cos = (dx * v.x + dy * v.y) / ((Math.hypot(dx, dy) || 1) * sv)
      const angle = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI
      if (angle < bestAngle) { bestAngle = angle; best = d }
    }
    return best
  }

  /**
   * The print keeps the speed you gave it, curves gently toward the device,
   * and shrinks as it travels "into" the screen.
   */
  private fly(item: HandItem, d: Device, v: { x: number; y: number }) {
    const c = item.card!
    this.hand.splice(this.hand.indexOf(item), 1)
    c.el.classList.remove('top')
    c.el.style.zIndex = '400'
    c.el.removeAttribute('role')
    c.el.tabIndex = -1
    const spin = clamp(v.x / 7, 320)
    const fling: Fling = { speed: Math.hypot(v.x, v.y) / Math.max(1, this.H), spin }
    const tid = this.on.thrown(d.peer, item, fling)
    this.trackOut(tid, d)
    this.placeHand(true)
    const land = () => { c.remove(); this.flash(d, item.preview?.thumb) }
    if (reducedMotion()) return land()

    const { x, y, r, s, lift, tx, ty } = c.sp
    const start = Math.hypot(d.x - x.x, d.y - y.x) || 1
    const len = Math.hypot(v.x, v.y) || 1
    let speed = Math.max(1300, Math.min(4200, len))
    let vx = (v.x / len) * speed
    let vy = (v.y / len) * speed
    let w = spin
    tx.target = ty.target = 0
    lift.set(1.15)
    c.run((dt) => {
      const dx = d.x - x.x
      const dy = d.y - y.x
      const dist = Math.hypot(dx, dy)
      // Steering grows as it closes in, so a slightly-off throw still curves home.
      const steer = Math.min(1, dt * (5 + 14 * (1 - dist / start)))
      vx += ((dx / (dist || 1)) * speed - vx) * steer
      vy += ((dy / (dist || 1)) * speed - vy) * steer
      speed = Math.max(1100, speed * (1 - dt * 0.5))
      x.x += vx * dt
      y.x += vy * dt
      w *= 1 - dt * 2.5
      r.x += w * dt
      s.x = 0.16 + 0.84 * Math.min(1, dist / start)
      tx.step(dt)
      ty.step(dt)
      return dist < 16 || dx * vx + dy * vy < 0
    }, land)
  }

  /** Tapping a device sends the whole hand there, one print after another. */
  private throwAll(d: Device) {
    if (!this.hand.length) return
    this.hand.slice().forEach((it, i) => setTimeout(() => {
      if (!this.hand.includes(it) || !this.devices.has(d.peer.dev)) return
      const pose = it.card!.pose
      const dx = d.x - pose.x
      const dy = d.y - pose.y
      const len = Math.hypot(dx, dy) || 1
      // Alternate a little sideways so the prints arc in different paths.
      const curve = (i % 2 ? 1 : -1) * 0.3
      this.fly(it, d, { x: ((dx - dy * curve) / len) * 2600, y: ((dy + dx * curve) / len) * 2600 })
    }, i * 170))
  }

  // ---- progress ----

  private trackOut(tid: string, d: Device) {
    this.outgoing.set(tid, d)
    d.active.add(tid)
    d.el.classList.add('busy', 'lit')
    d.fill.style.transform = 'scaleX(0)'
  }

  progress(tid: string, done: number, total: number) {
    const frac = total ? done / total : 1
    const d = this.outgoing.get(tid)
    if (d) d.fill.style.transform = `scaleX(${frac.toFixed(3)})`
    this.incoming.get(tid)?.card.develop(frac)
  }

  sent(tid: string) {
    const d = this.outgoing.get(tid)
    if (!d) return
    this.outgoing.delete(tid)
    d.active.delete(tid)
    if (d.active.size) return
    d.fill.style.transform = 'scaleX(1)'
    setTimeout(() => {
      if (d.active.size) return
      d.el.classList.remove('busy', 'lit')
    }, 900)
  }

  // ---- arrivals ----

  /** A print shoots out of the sender's screen toward you and slides to a stop. */
  arrive(tid: string, from: Peer, offer: Offer) {
    const card = new Card(this.layer, this.cw, offer.name, offer.thumb, offer.ratio)
    card.develop(offer.size ? 0 : 1)
    const land: Landed = { card, dx: (Math.random() - 0.5) * 0.55, dy: (Math.random() - 0.5) * 0.18, r: (Math.random() - 0.5) * 16 }
    this.pile.push(land)
    if (this.pile.length > MAX_PILE) this.pile.shift()!.card.remove()
    this.pile.forEach((l, i) => { l.card.el.style.zIndex = String(10 + i) })
    this.incoming.set(tid, { card, land })
    card.el.setAttribute('role', 'button')
    card.el.tabIndex = 0
    card.el.setAttribute('aria-label', `${offer.name} from ${from.name}`)
    const open = () => { if (card.el.classList.contains('ready')) this.on.open(tid) }
    card.el.addEventListener('click', open)
    card.el.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); open() } })

    const end = { x: this.pileAt.x + land.dx * this.cw, y: this.pileAt.y + land.dy * this.cw, r: land.r, s: 1, lift: 0, tx: 0, ty: 0 }
    const device = this.devices.get(from.dev)
    const start = device ? { x: device.x, y: device.y } : { x: this.W / 2, y: -card.h }
    if (device) this.flash(device, offer.thumb)
    if (reducedMotion()) { card.place(end); return }
    card.place({ ...start, r: land.r + clamp(offer.fling.spin * 0.25, 40), s: 0.16, lift: 1.3, tx: 0, ty: 25 })
    // Friction slide: a critically damped spring launched at exactly ω·distance
    // decays smoothly into place without overshoot. Harder throws arrive quicker.
    const k = Math.max(26, Math.min(80, 30 + offer.fling.speed * 10))
    const w0 = Math.sqrt(k)
    card.sp.x.v = (end.x - start.x) * w0
    card.sp.y.v = (end.y - start.y) * w0
    card.sp.r.v = clamp(offer.fling.spin, 400)
    card.moveTo(end, { x: [k, 1], y: [k, 1], r: [k * 0.8, 1], s: [230, 0.6], lift: [k * 0.5, 1], ty: [120, 0.7] })
  }

  received(tid: string) {
    const inc = this.incoming.get(tid)
    if (!inc) return
    this.incoming.delete(tid)
    const { card } = inc
    card.develop(1)
    card.el.classList.add('ready')
    // A small press as the print finishes developing.
    if (!reducedMotion()) { card.sp.s.v = 1.4; card.moveTo({}, { s: [320, 0.5] }) }
  }

  failed(tid: string) {
    const inc = this.incoming.get(tid)
    if (!inc) return
    this.incoming.delete(tid)
    const { card, land } = inc
    card.el.classList.add('lost')
    setTimeout(() => {
      this.pile.splice(this.pile.indexOf(land), 1)
      card.moveTo({ y: this.H + card.h, r: card.pose.r + 25, lift: 0.3 }, { y: [50, 1] }, () => card.remove())
    }, 1800)
  }
}

/** Display names, numbered when two devices share one ("iPhone", "iPhone 2"). */
function labels(peers: Peer[]) {
  const seen = new Map<string, number>()
  const out = new Map<Peer, string>()
  for (const p of peers) {
    const n = (seen.get(p.name) ?? 0) + 1
    seen.set(p.name, n)
    out.set(p, n > 1 ? `${p.name} ${n}` : p.name)
  }
  return out
}
