// The desk: your other devices stand along the far edge, picked files sit in
// your hand at the bottom, and received prints lie on the table in the middle.
// Every print can be picked up: throw it at a device (flick, drop it on the
// device, or swing the phone), flick it off the edge to get rid of it, or just
// move it around the table.
import type { HandPhase, Peer } from '../session.ts'
import type { Fling, Offer, Preview } from '../transfer.ts'
import { Card } from './card.ts'
import { buzz, play, unlock } from './feel.ts'
import { reducedMotion } from './motion.ts'
import { askForMotion, watchSwing } from './swing.ts'
import { sizeText } from './thumbs.ts'

export interface HandItem { file: File; preview?: Preview; card?: Card }

export interface StageEvents {
  /** A hand print reached a device: start sending. Returns the transfer id. */
  thrown(peer: Peer, item: HandItem, fling: Fling): string
  /** A received print was thrown on to another device. Returns the new transfer id. */
  forward(peer: Peer, tid: string, fling: Fling): string | undefined
  /** A received print was flicked off the table. */
  discard(tid: string): void
  open(tid: string): void
  noDevices(): void
  changed(hand: number, table: number): void
  /** This hand's state, for showing it live on the other devices. */
  hand(phase: HandPhase, at?: string): void
}

interface Device {
  peer: Peer
  el: HTMLButtonElement
  shot: HTMLImageElement
  fill: HTMLElement
  name: HTMLElement
  rate: HTMLElement
  x: number
  y: number
  active: Set<string>
  clear?: ReturnType<typeof setTimeout>
  holding?: ReturnType<typeof setTimeout>
}
interface Landed { tid: string; card: Card; dx: number; dy: number; r: number; ready: boolean }
interface Motion { v: { x: number; y: number }; speed: number; moved: number; quick: boolean }
interface Rules {
  canStart(): boolean
  /** Decide what happens when the print is let go (or thrown by a swing). */
  release(m: Motion, device: Device | undefined, off: boolean): void
  /** A device this print can't be thrown to: a received print never goes back to its sender. */
  not?: string
}
interface Rate { start: number; dev?: string }

const MAX_PILE = 24
const SLOT = 128
const ROW = 118
const DROP_RADIUS = 80
const clamp = (n: number, m: number) => Math.max(-m, Math.min(m, n))
const coarse = () => matchMedia('(pointer: coarse)').matches

export class Stage {
  private readonly root: HTMLElement
  private readonly layer: HTMLElement
  private readonly shelf: HTMLElement
  private readonly on: StageEvents
  private devices = new Map<string, Device>()
  private hand: HandItem[] = []
  private pile: Landed[] = []
  private incoming = new Map<string, Landed>()
  private outgoing = new Map<string, Device>()
  private rates = new Map<string, Rate>()
  private lastTarget?: string
  private W = 0
  private H = 0
  private cw = 150
  private handAt = { x: 0, y: 0 }
  private pileAt = { x: 0, y: 0 }
  private z = 20
  /** Drops whatever is held; used when the window loses focus mid-drag. */
  private letGo?: () => void

  constructor(root: HTMLElement, on: StageEvents) {
    this.root = root
    this.on = on
    this.layer = root.querySelector('.cards')!
    this.shelf = root.querySelector('.devices')!
    addEventListener('resize', () => this.layout())
    addEventListener('blur', () => this.letGo?.())
    this.layout()
  }

  // ---- geometry ----

  private layout() {
    const r = this.root.getBoundingClientRect()
    this.W = r.width
    this.H = r.height
    this.cw = Math.round(Math.max(118, Math.min(200, this.W * 0.38, this.H * 0.21)))
    const ch = this.cw * 1.25
    // Room under the hand for the hint and a row of buttons.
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
      l.card.place(this.restPose(l))
    }
  }

  private restPose(l: Landed) {
    // Keep prints on the table even when the window shrinks.
    const x = Math.max(this.cw / 2, Math.min(this.W - this.cw / 2, this.pileAt.x + l.dx * this.cw))
    const y = Math.max(this.devicesBottom(), Math.min(this.H - this.cw / 2, this.pileAt.y + l.dy * this.cw))
    return { x, y, r: l.r, s: 1, lift: 0, tx: 0, ty: 0 }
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

  private emit() { this.on.changed(this.hand.length, this.pile.length) }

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
    el.innerHTML = '<span class="peek" aria-hidden="true"></span><span class="body"><span class="screen"><img class="shot" alt=""><span class="fill"></span></span></span><span class="name"></span><span class="rate" aria-live="off"></span>'
    const d: Device = {
      peer, el, x: this.W / 2, y: 52, active: new Set(),
      shot: el.querySelector('.shot') as HTMLImageElement,
      fill: el.querySelector('.fill') as HTMLElement,
      name: el.querySelector('.name') as HTMLElement,
      rate: el.querySelector('.rate') as HTMLElement,
    }
    el.addEventListener('click', () => this.throwAll(d))
    this.shelf.appendChild(el)
    return d
  }

  /** The device under a screen point, for files dragged in from the computer. */
  deviceAt(clientX: number, clientY: number): Peer | undefined {
    const el = document.elementFromPoint(clientX, clientY)?.closest('.device')
    for (const d of this.devices.values()) if (d.el === el) return d.peer
    return undefined
  }

  /** Where each other device stands on this screen, for aiming the ball. */
  targets() { return [...this.devices.values()].map((d) => ({ peer: d.peer, x: d.x, y: d.y })) }

  /** Marks which device has the ball, and flashes the one that just caught or threw it. */
  ballWith(dev: string | undefined, flash = false) {
    for (const d of this.devices.values()) d.el.classList.toggle('has-ball', d.peer.dev === dev)
    const d = dev ? this.devices.get(dev) : undefined
    if (d && flash) this.flash(d)
  }

  /** Highlights the device files are being dragged over (from outside the page). */
  hover(peer: Peer | undefined) { this.setAim(peer && this.devices.get(peer.dev)) }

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

  private aimed?: Device
  private setAim(d: Device | undefined) {
    if (d === this.aimed) return
    this.aimed = d
    for (const q of this.devices.values()) q.el.classList.toggle('aim', q === d)
  }

  /** Another device lifted, aimed or put down a print. Shown as a print peeking out of it. */
  peerHand(peer: Peer, phase: HandPhase, atMe: boolean) {
    const d = this.devices.get(peer.dev)
    if (!d) return
    clearTimeout(d.holding)
    const holding = phase !== 'drop'
    d.el.classList.toggle('holding', holding)
    d.el.classList.toggle('at-me', holding && atMe)
    this.root.classList.toggle('incoming', [...this.devices.values()].some((q) => q.el.classList.contains('at-me')))
    // A device that disappears mid-throw must not leave its print hanging.
    if (holding) d.holding = setTimeout(() => this.peerHand(peer, 'drop', false), 8000)
  }

  // ---- hand ----

  addToHand(items: HandItem[]) {
    for (const it of items) {
      const c = new Card(this.layer, this.cw, it.file.name, it.preview)
      it.card = c
      // New prints slide up from below the edge of the screen.
      c.place({ x: this.handAt.x + (Math.random() - 0.5) * 60, y: this.H + c.h, r: (Math.random() - 0.5) * 24, lift: 0.8 })
      this.hand.unshift(it)
      this.grab(c, {
        canStart: () => this.hand[0] === it,
        release: (m, device, off) => {
          if (device) {
            // One flick sends the whole hand: the rest follow the first print in.
            this.throwHand(it, device, m.v)
            if (this.hand.length) setTimeout(() => this.throwAll(device), 140)
            return
          }
          if (off) {
            this.hand.splice(this.hand.indexOf(it), 1)
            this.flyOff(c, m.v)
            this.placeHand(true)
            return
          }
          if (m.quick && !this.devices.size) this.on.noDevices()
          this.placeHand(true)
        },
      })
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
      c.el.style.zIndex = String(300 - i)
      c.el.style.visibility = i > 3 ? 'hidden' : ''
      c.el.classList.toggle('top', i === 0)
      c.el.tabIndex = i === 0 ? 0 : -1
      c.el.setAttribute('role', i === 0 ? 'button' : 'presentation')
      if (i === 0) c.el.setAttribute('aria-label', `${h.file.name}. Throw it at a device, or choose a device.`)
      if (animated && !reducedMotion()) c.moveTo(pose, { x: [190, 0.8], y: [190, 0.8], r: [160, 0.72], s: [240, 0.8], lift: [110, 1], tx: [220, 0.62], ty: [220, 0.62] })
      else c.place(pose)
    })
    this.root.classList.toggle('holding', this.hand.length > 0)
    this.emit()
  }

  private throwHand(it: HandItem, d: Device, v: { x: number; y: number }) {
    this.hand.splice(this.hand.indexOf(it), 1)
    const fling = this.fling(v)
    const tid = this.on.thrown(d.peer, it, fling)
    this.fly(it.card!, d, v, tid, it.preview?.thumb)
    this.placeHand(true)
  }

  /** Tapping a device sends the whole hand there, one print after another. */
  private throwAll(d: Device) {
    if (!this.hand.length) return
    unlock()
    this.hand.slice().forEach((it, i) => setTimeout(() => {
      if (!this.hand.includes(it) || !this.devices.has(d.peer.dev)) return
      const pose = it.card!.pose
      const dx = d.x - pose.x
      const dy = d.y - pose.y
      const len = Math.hypot(dx, dy) || 1
      // Alternate a little sideways so the prints arc in different paths.
      const curve = (i % 2 ? 1 : -1) * 0.3
      this.throwHand(it, d, { x: ((dx - dy * curve) / len) * 2600, y: ((dy + dx * curve) / len) * 2600 })
    }, i * 170))
  }

  /** Sends whatever is in the hand to one device (files dropped onto it from the computer). */
  sendHandTo(peer: Peer) {
    const d = this.devices.get(peer.dev)
    if (d) this.throwAll(d)
  }

  // ---- picking up and letting go ----

  private grab(c: Card, rules: Rules) {
    const el = c.el
    let samples: { t: number; x: number; y: number }[] = []
    let offset = { x: 0, y: 0 }
    let origin = { x: 0, y: 0 }
    let started = 0
    let active = -1
    let stopSwing = () => {}
    const reachable = () => [...this.devices.values()].filter((d) => d.peer.dev !== rules.not)
    /** Devices this print may go to, fixed for the length of one drag. */
    let targets: Device[] = []

    const local = (e: { clientX: number; clientY: number }) => {
      const r = this.root.getBoundingClientRect()
      return { x: e.clientX - r.left, y: e.clientY - r.top }
    }
    const velocity = () => {
      const a = samples[0]!
      const b = samples[samples.length - 1]!
      const dt = Math.max(0.012, (b.t - a.t) / 1000)
      return { x: (b.x - a.x) / dt, y: (b.y - a.y) / dt }
    }

    const finish = (m: Motion) => {
      if (active === -1) return
      try { el.releasePointerCapture(active) } catch { /* already released */ }
      active = -1
      this.letGo = undefined
      stopSwing()
      el.classList.remove('held')
      this.root.classList.remove('lifting')
      const pose = c.pose
      // Fresh here: a device may have left during the drag.
      const now = reachable()
      const near = this.deviceNear(pose, now)
      const minFlick = coarse() ? 600 : 420
      const device = near ?? (m.speed > minFlick ? this.aim(pose, m.v, now) : undefined)
      // Only downward or sideways flicks leave the table; a missed throw upward comes back.
      const off = !device && m.speed > minFlick && m.v.y > -Math.abs(m.v.x) * 0.5 && this.leaves(pose, m.v)
      this.setAim(undefined)
      this.on.hand('drop')
      if (device) this.lastTarget = device.peer.dev
      rules.release(m, device, off)
    }

    el.addEventListener('pointerdown', (e) => {
      if (active !== -1 || !rules.canStart() || (e.pointerType === 'mouse' && e.button !== 0)) return
      e.preventDefault()
      unlock()
      active = e.pointerId
      try { el.setPointerCapture(e.pointerId) } catch { /* pointer already gone */ }
      const p = local(e)
      const pose = c.pose
      offset = { x: p.x - pose.x, y: p.y - pose.y }
      origin = p
      started = performance.now()
      samples = [{ t: started, ...p }]
      el.style.zIndex = String(500 + ++this.z)
      const { s, lift, r, tx, ty } = c.sp
      s.target = 1.05; s.k = 320; s.z = 0.7
      lift.target = 1; lift.k = 260; lift.z = 0.9
      r.k = 170; r.z = 0.7
      // Drag owns x/y; the rest keeps springing every frame.
      c.run((dt) => { s.step(dt); lift.step(dt); r.step(dt); tx.step(dt); ty.step(dt); return false })
      el.classList.add('held')
      this.root.classList.add('lifting')
      this.letGo = () => finish({ v: { x: 0, y: 0 }, speed: 0, moved: 99, quick: false })
      play('lift')
      buzz(8)
      this.on.hand('lift')
      targets = reachable()
      if (e.pointerType === 'touch' && targets.length) {
        askForMotion()
        // Swinging the phone throws the held print at the aimed (or last used) device.
        stopSwing = watchSwing(() => {
          const d = this.aimed ?? targets.find((q) => q.peer.dev === this.lastTarget) ?? targets[0]
          if (!d || performance.now() - started < 120) return
          const pose = c.pose
          const len = Math.hypot(d.x - pose.x, d.y - pose.y) || 1
          const v = { x: ((d.x - pose.x) / len) * 3000, y: ((d.y - pose.y) / len) * 3000 }
          this.setAim(d)
          buzz(20)
          finish({ v, speed: 3000, moved: 99, quick: false })
        })
      }
    })

    el.addEventListener('pointermove', (e) => {
      if (e.pointerId !== active) return
      // A mouse released outside the window never sends pointerup; buttons tells us.
      if (e.pointerType === 'mouse' && e.buttons === 0) return end(e)
      const p = local(e)
      const now = performance.now()
      samples.push({ t: now, ...p })
      while (samples.length > 2 && now - samples[0]!.t > 90) samples.shift()
      const v = velocity()
      c.sp.x.set(p.x - offset.x)
      c.sp.y.set(p.y - offset.y)
      // Held off-centre, the print swings around your finger like real paper;
      // it also leans into the motion in 3D.
      c.sp.r.target = clamp((offset.x * v.y - offset.y * v.x) * 0.00028, 26)
      c.sp.tx.target = clamp(v.x * 0.016, 22)
      c.sp.ty.target = clamp(-v.y * 0.016, 22)
      const drift = { x: p.x - origin.x, y: p.y - origin.y }
      const pose = c.pose
      const d = this.deviceNear(pose, targets) ?? (Math.hypot(drift.x, drift.y) > 28 ? this.aim(pose, drift, targets) : undefined)
      if (d !== this.aimed) {
        this.setAim(d)
        this.on.hand('aim', d?.peer.dev)
      }
    })

    const end = (e: PointerEvent) => {
      if (e.pointerId !== active) return
      const p = local(e)
      if (Math.hypot(p.x - samples[samples.length - 1]!.x, p.y - samples[samples.length - 1]!.y) > 1) samples.push({ t: performance.now(), ...p })
      const v = velocity()
      const moved = Math.hypot(p.x - origin.x, p.y - origin.y)
      finish({ v, speed: Math.hypot(v.x, v.y), moved, quick: moved < 6 && performance.now() - started < 350 })
    }
    el.addEventListener('pointerup', end)
    el.addEventListener('pointercancel', end)
    // Capture can be lost without a pointerup (window switch, system gesture): treat it as letting go.
    el.addEventListener('lostpointercapture', end)

    el.addEventListener('keydown', (e) => {
      if ((e.key !== 'Enter' && e.key !== ' ') || !rules.canStart()) return
      e.preventDefault()
      const first = this.devices.values().next().value as Device | undefined
      if (el.classList.contains('top')) {
        if (first) first.el.focus()
        else this.on.noDevices()
      } else {
        rules.release({ v: { x: 0, y: 0 }, speed: 0, moved: 0, quick: true }, undefined, false)
      }
    })
  }

  private fling(v: { x: number; y: number }): Fling {
    return { speed: Math.hypot(v.x, v.y) / Math.max(1, this.H), spin: clamp(v.x / 7, 320) }
  }

  /** A device whose body the print is held over (dropping counts as sending). */
  private deviceNear(p: { x: number; y: number }, devices: Device[]) {
    let best: Device | undefined
    let bestD = DROP_RADIUS
    for (const d of devices) {
      const dist = Math.hypot(d.x - p.x, d.y - p.y)
      if (dist < bestD) { bestD = dist; best = d }
    }
    return best
  }

  /** The device a motion points at: smallest angle between the motion and the device. */
  private aim(from: { x: number; y: number }, v: { x: number; y: number }, devices: Device[]): Device | undefined {
    const limit = devices.length === 1 ? 70 : 38
    let best: Device | undefined
    let bestAngle = limit
    const sv = Math.hypot(v.x, v.y) || 1
    for (const d of devices) {
      const dx = d.x - from.x
      const dy = d.y - from.y
      const cos = (dx * v.x + dy * v.y) / ((Math.hypot(dx, dy) || 1) * sv)
      const angle = (Math.acos(Math.max(-1, Math.min(1, cos))) * 180) / Math.PI
      if (angle < bestAngle) { bestAngle = angle; best = d }
    }
    return best
  }

  /** Whether a print moving like this would leave the screen within a moment. */
  private leaves(p: { x: number; y: number }, v: { x: number; y: number }) {
    const x = p.x + v.x * 0.45
    const y = p.y + v.y * 0.45
    return x < -this.cw * 0.2 || x > this.W + this.cw * 0.2 || y > this.H + this.cw * 0.2
  }

  /**
   * The print keeps the speed you gave it, curves gently toward the device,
   * and shrinks as it travels "into" the screen.
   */
  private fly(c: Card, d: Device, v: { x: number; y: number }, tid: string, thumb?: string) {
    c.el.classList.remove('top', 'held')
    c.el.style.zIndex = '900'
    c.el.removeAttribute('role')
    c.el.tabIndex = -1
    this.trackOut(tid, d)
    play('throw')
    buzz(15)
    const land = () => { c.remove(); this.flash(d, thumb); play('catch') }
    if (reducedMotion()) return land()

    const { x, y, r, s, lift, tx, ty } = c.sp
    const start = Math.hypot(d.x - x.x, d.y - y.x) || 1
    const len = Math.hypot(v.x, v.y) || 1
    let speed = Math.max(1300, Math.min(4200, len))
    let vx = (v.x / len) * speed
    let vy = (v.y / len) * speed
    let w = this.fling(v).spin
    let t = 0
    tx.target = ty.target = 0
    lift.set(1.15)
    c.run((dt) => {
      t += dt
      const dx = d.x - x.x
      const dy = d.y - y.x
      const dist = Math.hypot(dx, dy)
      // Steering grows as it closes in, so a slightly-off throw still curves home.
      const steer = Math.min(1, dt * (6 + 14 * Math.max(0, 1 - dist / start)))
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
      // Arrived, passed it, or (never expected) taking too long: it's in either way.
      return dist < 16 || dx * vx + dy * vy < 0 || t > 1.4
    }, land)
  }

  /** The print sails off the edge of the screen and is gone. */
  private flyOff(c: Card, v: { x: number; y: number }) {
    c.el.classList.remove('top', 'held')
    c.el.removeAttribute('role')
    c.el.tabIndex = -1
    play('trash')
    buzz(10)
    if (reducedMotion()) return c.remove()
    const { x, y, r, tx, ty } = c.sp
    const len = Math.hypot(v.x, v.y) || 1
    const speed = Math.max(1500, len)
    const vx = (v.x / len) * speed
    let vy = (v.y / len) * speed
    const w = this.fling(v).spin * 1.5
    let t = 0
    const margin = Math.max(c.w, c.h)
    c.run((dt) => {
      t += dt
      vy += 900 * dt
      x.x += vx * dt
      y.x += vy * dt
      r.x += w * dt
      tx.step(dt)
      ty.step(dt)
      return x.x < -margin || x.x > this.W + margin || y.x > this.H + margin || y.x < -margin || t > 2
    }, () => c.remove())
  }

  // ---- progress ----

  private trackOut(tid: string, d: Device) {
    this.outgoing.set(tid, d)
    this.rates.set(tid, { start: performance.now(), dev: d.peer.dev })
    d.active.add(tid)
    d.el.classList.add('busy', 'lit')
    d.fill.style.transform = 'scaleX(0)'
  }

  progress(tid: string, done: number, total: number) {
    const frac = total ? done / total : 1
    const d = this.outgoing.get(tid)
    if (d) d.fill.style.transform = `scaleX(${frac.toFixed(3)})`
    this.incoming.get(tid)?.card.develop(frac)
    // Speed under the device's name once there's enough to measure.
    const rate = this.rates.get(tid)
    const dev = rate?.dev && this.devices.get(rate.dev)
    const secs = rate ? (performance.now() - rate.start) / 1000 : 0
    if (dev && secs > 0.4 && done < total) dev.rate.textContent = `${sizeText(done / secs)}/s`
  }

  private done(tid: string) {
    const dev = this.devices.get(this.rates.get(tid)?.dev ?? '')
    this.rates.delete(tid)
    if (dev && ![...this.rates.values()].some((r) => r.dev === dev.peer.dev)) dev.rate.textContent = ''
  }

  sent(tid: string) {
    this.done(tid)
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

  // ---- arrivals and the table ----

  /** A print shoots out of the sender's screen toward you and slides to a stop. */
  arrive(tid: string, from: Peer, offer: Offer) {
    const card = new Card(this.layer, this.cw, offer.name, { thumb: offer.thumb, ratio: offer.ratio, note: offer.note })
    card.develop(offer.size ? 0 : 1)
    const land: Landed = { tid, card, dx: (Math.random() - 0.5) * 1.1, dy: (Math.random() - 0.5) * 0.4, r: (Math.random() - 0.5) * 16, ready: false }
    this.pile.push(land)
    if (this.pile.length > MAX_PILE) this.removeLanded(this.pile[0]!, true)
    card.el.style.zIndex = String(++this.z)
    this.incoming.set(tid, land)
    this.rates.set(tid, { start: performance.now(), dev: from.dev })
    card.el.setAttribute('role', 'button')
    card.el.tabIndex = 0
    card.el.setAttribute('aria-label', `${offer.name} from ${from.name}. Open it, throw it to another device, or flick it off the table to remove it.`)
    this.grab(card, {
      not: from.dev,
      canStart: () => this.pile.includes(land),
      release: (m, device, off) => {
        if (device && land.ready) {
          const fling = this.fling(m.v)
          const next = this.on.forward(device.peer, tid, fling)
          if (next) {
            this.removeLanded(land, false)
            this.fly(card, device, m.v, next, offer.thumb)
            return
          }
        }
        if (off) {
          this.removeLanded(land, false)
          this.flyOff(card, m.v)
          this.on.discard(tid)
          return
        }
        if (m.quick && land.ready) this.on.open(tid)
        // Let go anywhere else: it stays where you put it.
        const p = card.pose
        land.dx = (p.x - this.pileAt.x) / this.cw
        land.dy = (p.y - this.pileAt.y) / this.cw
        land.r = p.r
        card.moveTo(this.restPose(land), { x: [200, 1], y: [200, 1], r: [120, 0.9], s: [260, 0.7], lift: [120, 1], tx: [220, 0.7], ty: [220, 0.7] })
        play('land')
      },
    })
    this.emit()

    const end = this.restPose(land)
    const device = this.devices.get(from.dev)
    const start = device ? { x: device.x, y: device.y } : { x: this.W / 2, y: -card.h }
    if (device) this.flash(device, offer.thumb)
    this.peerHand(from, 'drop', false)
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
    // The soft thud when it touches down, about when the shadow meets it.
    setTimeout(() => { play('land'); buzz([8, 30, 8]) }, 260)
  }

  received(tid: string) {
    this.done(tid)
    const land = this.incoming.get(tid)
    if (!land) return
    this.incoming.delete(tid)
    land.ready = true
    land.card.develop(1)
    land.card.el.classList.add('ready')
    // A small press as the print finishes developing.
    if (!reducedMotion() && !land.card.el.classList.contains('held')) { land.card.sp.s.v = 1.4; land.card.moveTo({}, { s: [320, 0.5] }) }
  }

  failed(tid: string) {
    this.done(tid)
    const land = this.incoming.get(tid)
    if (!land) return
    this.incoming.delete(tid)
    land.card.el.classList.add('lost')
    setTimeout(() => {
      if (!this.pile.includes(land)) return
      this.removeLanded(land, false)
      this.flyOff(land.card, { x: 0, y: 900 })
    }, 1800)
  }

  /** Removes a received print from the table (Remove in the viewer, Clear table). */
  remove(tid: string) {
    const land = this.pile.find((l) => l.tid === tid)
    if (!land) return
    this.removeLanded(land, false)
    this.flyOff(land.card, { x: (Math.random() - 0.5) * 800, y: 1400 })
  }

  clearTable() {
    this.pile.slice().forEach((l, i) => setTimeout(() => {
      if (!this.pile.includes(l)) return
      this.removeLanded(l, false)
      this.flyOff(l.card, { x: (l.card.pose.x - this.W / 2) * 4, y: 1200 + Math.random() * 400 })
    }, i * 60))
  }

  private removeLanded(l: Landed, alsoCard: boolean) {
    this.pile.splice(this.pile.indexOf(l), 1)
    this.incoming.delete(l.tid)
    if (alsoCard) l.card.remove()
    this.emit()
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
