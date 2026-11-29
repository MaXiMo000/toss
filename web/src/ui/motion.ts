// A tiny spring integrator and one shared animation loop for everything that moves.

/** Users who ask for less motion get instant moves instead of springs. */
export const reducedMotion = () => matchMedia('(prefers-reduced-motion: reduce)').matches

type Step = (dt: number) => boolean
const steps = new Set<Step>()
let raf = 0
let last = 0

function tick(now: number) {
  // Clamp so a frozen background tab doesn't explode the springs when it wakes.
  const dt = Math.min(0.034, (now - last) / 1000)
  last = now
  for (const s of steps) if (s(dt)) steps.delete(s)
  raf = steps.size ? requestAnimationFrame(tick) : 0
}

/** Runs `step(dt)` every frame until it returns true. Returns a stopper. */
export function animate(step: Step): () => void {
  steps.add(step)
  if (!raf) { last = performance.now(); raf = requestAnimationFrame(tick) }
  return () => { steps.delete(step) }
}

/** Damped spring on one value: `k` stiffness, `z` damping ratio (1 = no overshoot). */
export class Spring {
  x: number
  v = 0
  target: number
  k: number
  z: number

  constructor(x: number, k = 170, z = 0.8) {
    this.x = x
    this.target = x
    this.k = k
    this.z = z
  }

  set(x: number) { this.x = this.target = x; this.v = 0 }

  step(dt: number) {
    // Fixed substeps keep stiff springs stable at low frame rates on old phones.
    const n = Math.ceil(dt / 0.008)
    const h = dt / n
    const c = 2 * this.z * Math.sqrt(this.k)
    for (let i = 0; i < n; i++) {
      this.v += (this.k * (this.target - this.x) - c * this.v) * h
      this.x += this.v * h
    }
  }

  settled(eps: number) { return Math.abs(this.target - this.x) < eps && Math.abs(this.v) < eps * 10 }
}
