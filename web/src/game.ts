// Messages of the paper-ball game, broadcast to every device in the room so
// everyone knows who has the ball. Speeds are in screen heights per second,
// so a throw feels the same on a phone and on a big monitor.

export type GameEvent =
  /** The ball left the sender's screen toward `to` (a device id). */
  | { t: 'ball'; to: string; vx: number; vy: number; spin: number; rally: number }
  /** `to` has the ball on its screen now. */
  | { t: 'got'; rally: number }
  /** The sender let the ball fall off the bottom of its screen. */
  | { t: 'miss'; rally: number }
  /** The sender opened the game; players already in answer with `here`. */
  | { t: 'in' }
  | { t: 'here'; holding: boolean }
  /** The sender closed the game. */
  | { t: 'out' }

export const MAX_SPEED = 3.2
export const MAX_SPIN = 8

const num = (v: unknown, max: number): v is number => typeof v === 'number' && isFinite(v) && Math.abs(v) <= max
const rally = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1e6

/** Rejects anything a well-behaved peer would never send. */
export function validGameEvent(e: unknown): e is GameEvent {
  if (!e || typeof e !== 'object') return false
  const m = e as Record<string, unknown>
  switch (m.t) {
    case 'ball':
      return typeof m.to === 'string' && m.to.length <= 32 && num(m.vx, MAX_SPEED) && num(m.vy, MAX_SPEED) && num(m.spin, MAX_SPIN) && rally(m.rally)
    case 'got':
    case 'miss':
      return rally(m.rally)
    case 'in':
    case 'out':
      return true
    case 'here':
      return typeof m.holding === 'boolean'
    default:
      return false
  }
}
