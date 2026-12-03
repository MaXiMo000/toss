// Throwing with the whole phone: while a print is held, a sharp swing of the
// device (read from the motion sensors) throws it, and in the game it hits the
// ball. iOS asks the user for permission once; Android allows it on secure
// pages.

type MotionAccess = { requestPermission?: () => Promise<'granted' | 'denied'> }

let state: 'unknown' | 'asking' | 'granted' | 'denied' = 'unknown'

/** Call from inside a touch handler; the iOS permission prompt needs a user gesture. */
export function askForMotion() {
  if (state !== 'unknown') return
  const DM = window.DeviceMotionEvent as unknown as MotionAccess | undefined
  if (!DM) { state = 'denied'; return }
  if (!DM.requestPermission) { state = 'granted'; return }
  state = 'asking'
  DM.requestPermission().then((r) => { state = r === 'granted' ? 'granted' : 'denied' }, () => { state = 'denied' })
}

/** True once motion is allowed, or while the user is being asked. */
export const motionReady = () => state === 'granted' || state === 'asking'

/** One swing: its sideways share (-1 left … 1 right, in screen terms) and wrist twist (rad/s). */
export interface Swing { side: number; twist: number }

/** Phone movement, in m/s² of acceleration without gravity, that counts as a throw. */
const THRESHOLD = 15

/** Calls `onThrow` each time the phone is swung hard (at most every 350 ms). Returns a stopper. */
export function watchSwing(onThrow: (s: Swing) => void): () => void {
  if (!motionReady()) return () => {}
  let quietUntil = 0
  let g = { x: 0, y: 0, z: 0 }
  let primed = false
  const on = (e: DeviceMotionEvent) => {
    let mag: number
    let side: number
    const a = e.acceleration
    if (a && a.x !== null && a.y !== null && a.z !== null) {
      mag = Math.hypot(a.x, a.y, a.z)
      side = a.x / (mag || 1)
    } else {
      // Older Android: remove gravity with a slow low-pass filter.
      const ig = e.accelerationIncludingGravity
      if (!ig || ig.x === null || ig.y === null || ig.z === null) return
      if (!primed) { g = { x: ig.x, y: ig.y, z: ig.z }; primed = true }
      g = { x: g.x * 0.85 + ig.x * 0.15, y: g.y * 0.85 + ig.y * 0.15, z: g.z * 0.85 + ig.z * 0.15 }
      mag = Math.hypot(ig.x - g.x, ig.y - g.y, ig.z - g.z)
      side = (ig.x - g.x) / (mag || 1)
    }
    if (mag > THRESHOLD && e.timeStamp > quietUntil) {
      quietUntil = e.timeStamp + 350
      onThrow({ side, twist: ((e.rotationRate?.alpha ?? 0) * Math.PI) / 180 })
    }
  }
  addEventListener('devicemotion', on)
  return () => removeEventListener('devicemotion', on)
}
