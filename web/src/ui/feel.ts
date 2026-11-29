// Sound and touch feedback. Sounds are synthesized (filtered noise and short
// tones), so there are no audio files to load. Browsers only allow audio after
// a user gesture, so the context is created on the first press.

export type Sound = 'lift' | 'throw' | 'land' | 'catch' | 'trash'

let ctx: AudioContext | undefined
let noise: AudioBuffer | undefined
let muted = (() => { try { return localStorage.getItem('toss.sound') === 'off' } catch { return false } })()

export const isMuted = () => muted

export function setMuted(on: boolean) {
  muted = on
  try { localStorage.setItem('toss.sound', on ? 'off' : 'on') } catch { /* not persisted */ }
}

/** Call from a pointer or key handler: creates or resumes audio inside the gesture. */
export function unlock() {
  const AC = window.AudioContext || (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!AC) return
  if (!ctx) {
    ctx = new AC()
    noise = ctx.createBuffer(1, ctx.sampleRate * 0.6, ctx.sampleRate)
    const d = noise.getChannelData(0)
    for (let i = 0; i < d.length; i++) d[i] = Math.random() * 2 - 1
  }
  if (ctx.state === 'suspended') void ctx.resume()
}

function burst(t: number, dur: number, filter: BiquadFilterType, f0: number, f1: number, gain: number, q = 0.8) {
  const src = ctx!.createBufferSource()
  src.buffer = noise!
  const bq = ctx!.createBiquadFilter()
  bq.type = filter
  bq.Q.value = q
  bq.frequency.setValueAtTime(f0, t)
  bq.frequency.exponentialRampToValueAtTime(f1, t + dur)
  const g = ctx!.createGain()
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(gain, t + Math.min(0.03, dur / 3))
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  src.connect(bq).connect(g).connect(ctx!.destination)
  src.start(t, Math.random() * 0.2, dur + 0.05)
}

function tone(t: number, dur: number, f0: number, f1: number, gain: number) {
  const o = ctx!.createOscillator()
  o.type = 'sine'
  o.frequency.setValueAtTime(f0, t)
  o.frequency.exponentialRampToValueAtTime(f1, t + dur)
  const g = ctx!.createGain()
  g.gain.setValueAtTime(0.0001, t)
  g.gain.exponentialRampToValueAtTime(gain, t + 0.008)
  g.gain.exponentialRampToValueAtTime(0.0001, t + dur)
  o.connect(g).connect(ctx!.destination)
  o.start(t)
  o.stop(t + dur + 0.02)
}

export function play(s: Sound) {
  if (muted || !ctx || !noise || ctx.state !== 'running') return
  const t = ctx.currentTime
  switch (s) {
    case 'lift': burst(t, 0.07, 'highpass', 2600, 3400, 0.05); break
    case 'throw': burst(t, 0.28, 'bandpass', 500, 2400, 0.12, 1.2); break
    case 'land': burst(t, 0.12, 'lowpass', 1400, 300, 0.16); tone(t, 0.09, 160, 70, 0.12); break
    case 'catch': tone(t, 0.08, 660, 990, 0.06); tone(t + 0.06, 0.1, 990, 1320, 0.05); break
    case 'trash': burst(t, 0.22, 'bandpass', 1800, 400, 0.1, 1.5); break
  }
}

/** A short vibration where the device supports it (Android; iOS ignores it). */
export function buzz(pattern: number | number[]) {
  if (!muted && navigator.vibrate) navigator.vibrate(pattern)
}
