// Abuse limits for the relay. shortcut: in-memory, single process; move to a shared store if you run several instances.

/** Fixed-window counter per key. */
export class RateLimiter {
  private hits = new Map<string, { n: number; reset: number }>()
  private readonly limit: number
  private readonly windowMs: number

  constructor(limit: number, windowMs: number) {
    this.limit = limit
    this.windowMs = windowMs
  }

  take(key: string, now = Date.now()): boolean {
    if (this.hits.size > 50_000) for (const [k, v] of this.hits) if (v.reset < now) this.hits.delete(k)
    const h = this.hits.get(key)
    if (!h || h.reset < now) {
      this.hits.set(key, { n: 1, reset: now + this.windowMs })
      return true
    }
    return ++h.n <= this.limit
  }
}

/** Counts live connections per key. */
export class ConnectionCounter {
  private open = new Map<string, number>()
  private readonly max: number

  constructor(max: number) {
    this.max = max
  }

  acquire(key: string): boolean {
    const n = this.open.get(key) ?? 0
    if (n >= this.max) return false
    this.open.set(key, n + 1)
    return true
  }

  release(key: string): void {
    const n = (this.open.get(key) ?? 1) - 1
    if (n <= 0) this.open.delete(key)
    else this.open.set(key, n)
  }
}
