// End-to-end encryption. A room is a random 32-byte secret that travels only
// in the link fragment (never sent to the server). Everything devices say to
// each other is sealed with AES-GCM under a key hashed from that secret.

const subtle = crypto.subtle
const enc = new TextEncoder()
const dec = new TextDecoder()

type Bytes = Uint8Array<ArrayBuffer>

export interface Room {
  secret: Bytes
  /** Public, opaque id the server groups sockets by. */
  id: string
  key: CryptoKey
}

const concat = (...parts: Uint8Array[]): Bytes => {
  const out = new Uint8Array(parts.reduce((n, p) => n + p.length, 0))
  let o = 0
  for (const p of parts) { out.set(p, o); o += p.length }
  return out
}

const sha256 = async (...parts: Uint8Array[]) => new Uint8Array(await subtle.digest('SHA-256', concat(...parts)))
const aesKey = (raw: Bytes) => subtle.importKey('raw', raw, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt'])

export const newSecret = (): Bytes => crypto.getRandomValues(new Uint8Array(32))

export async function openRoom(secret: Bytes): Promise<Room> {
  const idBytes = await sha256(enc.encode('toss/room/v1'), secret)
  const id = Array.prototype.map.call(idBytes.subarray(0, 16), (b: number) => (b < 16 ? '0' : '') + b.toString(16)).join('')
  // A hash is a sound key derivation here because the secret is already 256 random bits.
  const key = await aesKey(await sha256(enc.encode('toss/aes/v1'), secret))
  return { secret, id, key }
}

/** iv (12 bytes) followed by the ciphertext and tag. */
export async function seal(key: CryptoKey, plain: Uint8Array, reserve = 0): Promise<Bytes> {
  const iv = crypto.getRandomValues(new Uint8Array(12))
  const ct = new Uint8Array(await subtle.encrypt({ name: 'AES-GCM', iv }, key, plain as Bytes))
  // `reserve` leaves room at the front for a transport header so we copy only once.
  const out = new Uint8Array(reserve + 12 + ct.length)
  out.set(iv, reserve)
  out.set(ct, reserve + 12)
  return out
}

export async function unseal(key: CryptoKey, sealed: Uint8Array): Promise<Bytes> {
  if (sealed.length < 28) throw new Error('short frame')
  return new Uint8Array(await subtle.decrypt({ name: 'AES-GCM', iv: sealed.subarray(0, 12) as Bytes }, key, sealed.subarray(12) as Bytes))
}

export const sealJson = async (key: CryptoKey, value: unknown) => toB64(await seal(key, enc.encode(JSON.stringify(value))))
export const unsealJson = async (key: CryptoKey, b64: string): Promise<unknown> => JSON.parse(dec.decode(await unseal(key, fromB64(b64))))

// Base64 without the spread operator, which overflows the stack on big arrays in old engines.
export function toB64(bytes: Uint8Array): string {
  let s = ''
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode.apply(null, bytes.subarray(i, i + 0x8000) as unknown as number[])
  return btoa(s)
}

export function fromB64(b64: string): Bytes {
  const s = atob(b64)
  const out = new Uint8Array(s.length)
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i)
  return out
}

export const toB64Url = (bytes: Uint8Array) => toB64(bytes).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
export const fromB64Url = (s: string) => fromB64(s.replace(/-/g, '+').replace(/_/g, '/') + '==='.slice((s.length + 3) % 4))

// Joining by short code: the newcomer and an existing member agree on a key
// with ECDH and the member hands over the room secret under it. The host must
// approve the newcomer by name first, so a guessed code alone gets nobody in.

export async function newExchange() {
  const pair = await subtle.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, false, ['deriveBits'])
  const pub = toB64(new Uint8Array(await subtle.exportKey('raw', pair.publicKey)))
  return { pair, pub }
}

async function sharedKey(own: CryptoKeyPair, theirPub: string) {
  const their = await subtle.importKey('raw', fromB64(theirPub), { name: 'ECDH', namedCurve: 'P-256' }, false, [])
  const bits = new Uint8Array(await subtle.deriveBits({ name: 'ECDH', public: their }, own.privateKey, 256))
  return aesKey(await sha256(enc.encode('toss/join/v1'), bits))
}

export async function wrapSecret(secret: Uint8Array, theirPub: string) {
  const own = await newExchange()
  const box = await seal(await sharedKey(own.pair, theirPub), secret)
  return JSON.stringify({ pub: own.pub, box: toB64(box) })
}

export async function unwrapSecret(own: CryptoKeyPair, wrapped: string): Promise<Bytes> {
  const { pub, box } = JSON.parse(wrapped) as { pub: string; box: string }
  const secret = await unseal(await sharedKey(own, pub), fromB64(box))
  if (secret.length !== 32) throw new Error('bad secret')
  return secret
}
