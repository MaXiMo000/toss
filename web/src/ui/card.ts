// A photo print that moves on springs: position, rotation, scale, 3D tilt
// (tx, ty) and "lift" (how far above the desk it floats, shown by its shadow).
import { animate, Spring } from './motion.ts'
import type { Preview } from '../transfer.ts'
import { extOf } from './thumbs.ts'

export interface Pose { x: number; y: number; r: number; s: number; lift: number; tx: number; ty: number }
type Axis = keyof Pose
const AXES: Axis[] = ['x', 'y', 'r', 's', 'lift', 'tx', 'ty']

const BORDER = 0.045
const FOOT = 26

export class Card {
  readonly el: HTMLElement
  readonly thumb?: string
  private readonly shade: HTMLElement
  private readonly img?: HTMLImageElement
  private readonly bar: HTMLElement
  private readonly ratio: number
  readonly sp: Record<Axis, Spring>
  w = 0
  h = 0
  private stopper?: () => void
  private shown = ''
  private sheen = ''

  constructor(layer: HTMLElement, width: number, name: string, preview?: Preview) {
    const thumb = preview?.thumb
    const ratio = preview?.ratio
    this.thumb = thumb
    // Real shape for pictures, a gentle portrait for everything else; extremes are cropped.
    this.ratio = thumb && ratio ? Math.min(1.45, Math.max(0.66, ratio)) : preview?.note !== undefined ? 1.05 : 1.2
    this.el = document.createElement('div')
    this.el.className = preview?.note !== undefined ? 'card is-note' : 'card'
    this.shade = document.createElement('div')
    this.shade.className = 'shade'
    const face = document.createElement('div')
    face.className = 'face'
    const photo = document.createElement('div')
    photo.className = 'photo'
    if (preview?.note !== undefined) {
      const note = document.createElement('div')
      note.className = 'note'
      note.textContent = preview.note
      photo.appendChild(note)
    } else if (thumb) {
      this.img = document.createElement('img')
      this.img.alt = ''
      this.img.draggable = false
      this.img.src = thumb
      photo.appendChild(this.img)
    } else {
      const glyph = document.createElement('div')
      glyph.className = 'glyph'
      glyph.textContent = extOf(name)
      photo.appendChild(glyph)
    }
    const label = document.createElement('div')
    label.className = 'label'
    label.textContent = name
    this.bar = document.createElement('div')
    this.bar.className = 'bar'
    const gloss = document.createElement('div')
    gloss.className = 'gloss'
    face.append(photo, label, this.bar, gloss)
    this.el.append(this.shade, face)
    layer.appendChild(this.el)
    this.sp = {
      x: new Spring(0), y: new Spring(0), r: new Spring(0), s: new Spring(1), lift: new Spring(0),
      tx: new Spring(0, 220, 0.62), ty: new Spring(0, 220, 0.62),
    }
    this.size(width)
  }

  size(width: number) {
    const b = Math.round(width * BORDER)
    this.w = width
    this.h = Math.round((width - b * 2) * this.ratio + b + FOOT)
    const st = this.el.style
    st.width = `${this.w}px`
    st.height = `${this.h}px`
    st.setProperty('--b', `${b}px`)
    this.render()
  }

  get pose(): Pose {
    const sp = this.sp
    return { x: sp.x.x, y: sp.y.x, r: sp.r.x, s: sp.s.x, lift: sp.lift.x, tx: sp.tx.x, ty: sp.ty.x }
  }

  place(p: Partial<Pose>) {
    for (const a of AXES) if (p[a] !== undefined) this.sp[a].set(p[a]!)
    this.render()
  }

  /** Springs toward `to`; `tune` sets [stiffness, damping] per axis. Calls `done` once settled. */
  moveTo(to: Partial<Pose>, tune: Partial<Record<Axis, [number, number]>> = {}, done?: () => void) {
    for (const a of AXES) {
      if (to[a] !== undefined) this.sp[a].target = to[a]!
      const t = tune[a]
      if (t) { this.sp[a].k = t[0]; this.sp[a].z = t[1] }
    }
    this.run((dt) => {
      for (const a of AXES) this.sp[a].step(dt)
      return this.settled()
    }, done)
  }

  /** Drives the card with a custom step (drag, flight); the step returns true when finished. */
  run(step: (dt: number) => boolean, done?: () => void) {
    this.stopper?.()
    this.stopper = animate((dt) => {
      const fin = step(dt)
      this.render()
      if (fin) { this.stopper = undefined; done?.() }
      return fin
    })
  }

  stop() { this.stopper?.(); this.stopper = undefined }

  settled() {
    const { x, y, r, s, lift, tx, ty } = this.sp
    return x.settled(0.25) && y.settled(0.25) && r.settled(0.15) && s.settled(0.002) && lift.settled(0.004) && tx.settled(0.2) && ty.settled(0.2)
  }

  render() {
    const { x, y, r, s, lift, tx, ty } = this.sp
    const l = Math.max(0, lift.x)
    let t = `translate3d(${(x.x - this.w / 2).toFixed(1)}px,${(y.x - this.h / 2).toFixed(1)}px,0) rotate(${r.x.toFixed(2)}deg)`
    // Flat cards stay plain 2D layers; the 3D part only exists while tilted.
    if (Math.abs(tx.x) > 0.05 || Math.abs(ty.x) > 0.05) t += ` rotateX(${ty.x.toFixed(2)}deg) rotateY(${tx.x.toFixed(2)}deg)`
    t += ` scale(${Math.max(0.01, s.x).toFixed(3)})`
    const key = t + l.toFixed(3)
    if (key !== this.shown) {
      this.el.style.transform = t
      this.shown = key
      // The shadow falls away from the lamp (top-left) as the print rises; gloss slides with the tilt.
      this.shade.style.transform = `translate3d(${(l * 10).toFixed(1)}px,${(2 + l * 24).toFixed(1)}px,0) scale(${(1 - l * 0.04).toFixed(3)})`
      this.shade.style.opacity = (0.55 - l * 0.3).toFixed(3)
      const g = `${(50 - tx.x * 2.2 + r.x).toFixed(0)}%`
      if (g !== this.sheen) { this.sheen = g; this.el.style.setProperty('--g', g) }
    }
  }

  /** 0..1 while bytes arrive: the print develops from grey and soft to sharp. */
  develop(p: number) {
    const q = 1 - Math.min(1, Math.max(0, p))
    if (this.img) this.img.style.filter = q > 0.001 ? `grayscale(${q.toFixed(2)}) blur(${(q * 5).toFixed(1)}px) contrast(${(1 - q * 0.3).toFixed(2)})` : ''
    this.bar.style.transform = `scaleX(${(1 - q).toFixed(3)})`
    this.el.classList.toggle('loading', q > 0.001)
  }

  remove() {
    this.stop()
    this.el.remove()
  }
}
