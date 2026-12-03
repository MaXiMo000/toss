// Messages of the paper-ball game, broadcast to every device in the room so
// everyone knows who has the ball. Speeds are in screen heights per second,
// so a throw feels the same on a phone and on a big monitor.

export type GameEvent =
  /** The ball left the sender's screen toward `to` (a device id). */
  | { t: 'ball'; to: string; vx: number; vy: number; spin: number; rally: number }
  /** `to` has the ball on its screen now. */
  | { t: 'got'; rally: number }
  /** The sender let the ball fall off the bottom of its screen; `by` (who threw it to them) scores. */
  | { t: 'miss'; rally: number; by?: string }
  /** The sender opened the game; players already in answer with `here`. Both carry the sender's score. */
  | { t: 'in'; score: number }
  | { t: 'here'; holding: boolean; score: number }
  /** The sender closed the game. */
  | { t: 'out' }

export const MAX_SPEED = 3.2
export const MAX_SPIN = 8
/** Points that win a game; then every score goes back to 0. */
export const WIN = 11

const num = (v: unknown, max: number): v is number => typeof v === 'number' && isFinite(v) && Math.abs(v) <= max
const dev = (v: unknown): v is string => typeof v === 'string' && v.length <= 32
const score = (v: unknown) => Number.isInteger(v) && (v as number) >= 0 && (v as number) < WIN
const rally = (v: unknown): v is number => Number.isInteger(v) && (v as number) >= 0 && (v as number) <= 1e6

/** Rejects anything a well-behaved peer would never send. */
export function validGameEvent(e: unknown): e is GameEvent {
  if (!e || typeof e !== 'object') return false
  const m = e as Record<string, unknown>
  switch (m.t) {
    case 'ball':
      return dev(m.to) && num(m.vx, MAX_SPEED) && num(m.vy, MAX_SPEED) && num(m.spin, MAX_SPIN) && rally(m.rally)
    case 'got':
      return rally(m.rally)
    case 'miss':
      return rally(m.rally) && (m.by === undefined || dev(m.by))
    case 'in':
      return score(m.score)
    case 'here':
      return typeof m.holding === 'boolean' && score(m.score)
    case 'out':
      return true
    default:
      return false
  }
}
