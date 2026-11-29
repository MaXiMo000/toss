// What this device is called and how it remembers its room between visits.

export type Kind = 'phone' | 'tablet' | 'laptop' | 'desktop'

export interface Identity {
  /** Stable across reloads, so other devices keep it in the same spot after a reconnect. */
  dev: string
  name: string
  kind: Kind
}

// Storage can be missing or throw (private mode, blocked site data); the app still works for the visit.
const read = (k: string, store = () => localStorage) => { try { return store().getItem(k) } catch { return null } }
const write = (k: string, v: string | null, store = () => localStorage) => {
  try { if (v === null) store().removeItem(k); else store().setItem(k, v) } catch { /* not persisted */ }
}
const tab = () => sessionStorage

export function detect(ua = navigator.userAgent, touch = navigator.maxTouchPoints || 0): { name: string; kind: Kind } {
  if (/iPad/.test(ua) || (/Macintosh/.test(ua) && touch > 1)) return { name: 'iPad', kind: 'tablet' }
  if (/iPhone|iPod/.test(ua)) return { name: 'iPhone', kind: 'phone' }
  if (/Android/.test(ua)) {
    const tablet = !/Mobile/.test(ua)
    // "Android 10; vivo 1906)" -> "vivo"; model codes alone are meaningless to people.
    const model = /Android [^;)]*;\s*([^;)]+?)(?:\s+Build|\))/.exec(ua)?.[1] ?? ''
    const brand = /^(vivo|oppo|realme|redmi|xiaomi|poco|oneplus|samsung|nokia|motorola|moto|huawei|honor|pixel|nothing|iqoo|infinix|tecno|lava|micromax)/i.exec(model)?.[1]
      ?? (/^SM-/.test(model) ? 'Samsung' : /^Pixel/.test(model) ? 'Pixel' : '')
    const label = brand ? brand[0]!.toUpperCase() + brand.slice(1).toLowerCase() : 'Android'
    return { name: `${label === 'Vivo' ? 'vivo' : label} ${tablet ? 'tablet' : 'phone'}`, kind: tablet ? 'tablet' : 'phone' }
  }
  if (/CrOS/.test(ua)) return { name: 'Chromebook', kind: 'laptop' }
  if (/Macintosh/.test(ua)) return { name: 'Mac', kind: 'laptop' }
  if (/Windows/.test(ua)) return { name: 'Windows PC', kind: 'desktop' }
  if (/Linux/.test(ua)) return { name: 'Linux PC', kind: 'desktop' }
  return { name: 'This device', kind: 'desktop' }
}

const randomHex = (n: number) => Array.prototype.map.call(crypto.getRandomValues(new Uint8Array(n)), (b: number) => (b < 16 ? '0' : '') + b.toString(16)).join('')

export function identity(): Identity {
  const guess = detect()
  // Per tab, so two tabs of one browser are two devices, while a reload stays the same device.
  let dev = read('toss.dev', tab)
  if (!dev) { dev = randomHex(8); write('toss.dev', dev, tab) }
  return { dev, name: (read('toss.name') || guess.name).slice(0, 32), kind: guess.kind }
}

export const saveName = (name: string) => write('toss.name', name)
export const loadSecret = () => read('toss.room')
export const saveSecret = (s: string | null) => write('toss.room', s)
