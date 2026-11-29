// Throwing with the whole phone: while a print is held, a sharp swing of the
// device (read from the motion sensors) throws it. iOS asks the user for
// permission once; Android allows it on secure pages.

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

export const motionReady = () => state === 'granted'

/** Phone movement, in m/s² of acceleration without gravity, that counts as a throw. */
const THRESHOLD = 15

/** Calls `onThrow` once when the phone is swung hard. Returns a stopper. */
export function watchSwing(onThrow: () => void): () => void {
  if (state !== 'granted' && state !== 'asking') return () => {}
  let fired = false
  let g = { x: 0, y: 0, z: 0 }
  let primed = false
  const on = (e: DeviceMotionEvent) => {
    let mag: number
    const a = e.acceleration
    if (a && a.x !== null && a.y !== null && a.z !== null) {
      mag = Math.hypot(a.x, a.y, a.z)
    } else {
      // Older Android: remove gravity with a slow low-pass filter.
      const ig = e.accelerationIncludingGravity
      if (!ig || ig.x === null || ig.y === null || ig.z === null) return
      if (!primed) { g = { x: ig.x, y: ig.y, z: ig.z }; primed = true }
      g = { x: g.x * 0.85 + ig.x * 0.15, y: g.y * 0.85 + ig.y * 0.15, z: g.z * 0.85 + ig.z * 0.15 }
      mag = Math.hypot(ig.x - g.x, ig.y - g.y, ig.z - g.z)
    }
    if (!fired && mag > THRESHOLD) {
      fired = true
      onThrow()
    }
  }
  addEventListener('devicemotion', on)
  return () => removeEventListener('devicemotion', on)
}
