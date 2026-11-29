// Moves files between devices in encrypted 64 KB chunks with credit-based
// flow control: the sender keeps at most WINDOW chunks unacknowledged, so
// neither the relay nor a slow phone ever has to buffer a whole file.
// Chunks carry their index, so they may arrive by either path in any order.
import { seal, unseal } from './crypto.ts'

export const CHUNK = 64 * 1024
const WINDOW = 24
const ACK_EVERY = 6
const STALL_MS = 30_000
/** No ack for this long with chunks in flight: resend from the first gap (a path may have dropped them). */
const NUDGE_MS = 4_000
export const MAX_FILE = 4 * 1024 ** 3
/** Characters of a text file shown on its card before the bytes arrive. */
export const NOTE_PREVIEW = 600
/** Bytes before the sealed chunk: 4 for the relay's peer id. */
const HEAD = 4

/** How the card left the sender's hand, so the receiver can replay the throw. */
export interface Fling { speed: number; spin: number }

/** A small picture of the file and its height/width ratio, so the receiver can show the real shape at once. */
export interface Preview { thumb?: string; ratio?: number; note?: string }

export interface Offer { k: 'offer'; tid: string; name: string; size: number; type: string; thumb?: string; ratio?: number; note?: string; fling: Fling }
export type Control = Offer | { k: 'accept'; tid: string } | { k: 'ack'; tid: string; got: number; low: number } | { k: 'cancel'; tid: string }

export interface Wire {
  key(): CryptoKey | undefined
  control(to: number, m: Control): void
  /** Sends a frame with HEAD spare bytes in front; false when no path is open. */
  frame(to: number, frame: Uint8Array<ArrayBuffer>): boolean
}

export interface TransferEvents {
  progress(tid: string, done: number, total: number): void
  /** Sender side: delivered, or failed with a reason. */
  sent(tid: string, ok: boolean, reason?: string): void
  incoming(from: number, offer: Offer): void
  received(tid: string, file: File): void
  failed(tid: string, reason: string): void
}

interface Out { tid: string; to: number; file: File; chunks: number; next: number; acked: number; low: number; pumping: boolean; stall?: ReturnType<typeof setTimeout>; nudge?: ReturnType<typeof setTimeout> }
interface In { offer: Offer; from: number; parts: (ArrayBuffer | undefined)[]; count: number; low: number; bytes: number; stall?: ReturnType<typeof setTimeout> }

const tidBytes = (tid: string) => {
  const b = new Uint8Array(8)
  for (let i = 0; i < 8; i++) b[i] = parseInt(tid.slice(i * 2, i * 2 + 2), 16)
  return b
}
const tidHex = (b: Uint8Array) => Array.prototype.map.call(b.subarray(0, 8), (x: number) => (x < 16 ? '0' : '') + x.toString(16)).join('')
export const newTid = () => tidHex(crypto.getRandomValues(new Uint8Array(8)))

// Blob.arrayBuffer() is missing before Chrome 76 / Safari 14.
const readSlice = (blob: Blob) => new Response(blob).arrayBuffer()

const cleanName = (s: string) => s.replace(/[\u0000-\u001f\u007f/\\]/g, '_').slice(0, 180) || 'file'

/** Rejects anything a well-behaved peer would never send. */
export function validOffer(m: Record<string, unknown>): m is Offer & Record<string, unknown> {
  const f = m.fling as Fling | undefined
  return typeof m.tid === 'string' && /^[0-9a-f]{16}$/.test(m.tid)
    && typeof m.name === 'string' && m.name.length <= 255
    && Number.isInteger(m.size) && (m.size as number) >= 0 && (m.size as number) <= MAX_FILE
    && typeof m.type === 'string' && m.type.length <= 128
    && (m.thumb === undefined || (typeof m.thumb === 'string' && m.thumb.length < 60_000 && /^data:image\/(jpeg|png|webp);base64,/.test(m.thumb)))
    && (m.ratio === undefined || (typeof m.ratio === 'number' && m.ratio >= 0.2 && m.ratio <= 5))
    && (m.note === undefined || (typeof m.note === 'string' && m.note.length <= NOTE_PREVIEW))
    && !!f && typeof f.speed === 'number' && typeof f.spin === 'number' && isFinite(f.speed) && isFinite(f.spin)
}

export class Transfers {
  private outs = new Map<string, Out>()
  private ins = new Map<string, In>()
  private readonly wire: Wire
  private readonly on: TransferEvents

  constructor(wire: Wire, on: TransferEvents) {
    this.wire = wire
    this.on = on
  }

  send(to: number, file: File, fling: Fling, preview?: Preview): string {
    const tid = newTid()
    const o: Out = { tid, to, file, chunks: Math.ceil(file.size / CHUNK), next: 0, acked: 0, low: 0, pumping: false }
    this.outs.set(tid, o)
    this.arm(o, () => this.finishOut(o, false, 'The other device did not answer'))
    this.wire.control(to, { k: 'offer', tid, name: file.name, size: file.size, type: file.type, thumb: preview?.thumb, ratio: preview?.ratio, note: preview?.note, fling })
    return tid
  }

  cancel(tid: string) {
    const o = this.outs.get(tid)
    if (o) { this.wire.control(o.to, { k: 'cancel', tid }); this.finishOut(o, false, 'Cancelled') }
  }

  /** A peer left: everything in flight with it fails now instead of timing out. */
  peerGone(peer: number) {
    for (const o of this.outs.values()) if (o.to === peer) this.finishOut(o, false, 'The device went offline')
    for (const [tid, i] of this.ins) if (i.from === peer) this.finishIn(tid, 'The sender went offline')
  }

  onControl(from: number, m: Control) {
    if (m.k === 'offer') {
      if (this.ins.has(m.tid)) return
      const offer = { ...m, name: cleanName(m.name) }
      const i: In = { offer, from, parts: new Array(Math.ceil(m.size / CHUNK)), count: 0, low: 0, bytes: 0 }
      this.ins.set(m.tid, i)
      this.on.incoming(from, offer)
      this.armIn(m.tid, i)
      this.wire.control(from, { k: 'accept', tid: m.tid })
      if (i.parts.length === 0) this.complete(m.tid, i)
      return
    }
    if (m.k === 'cancel') {
      if (this.ins.get(m.tid)?.from === from) this.finishIn(m.tid, 'The sender cancelled')
      const o = this.outs.get(m.tid)
      if (o?.to === from) this.finishOut(o, false, 'The other device cancelled')
      return
    }
    const o = this.outs.get(m.tid)
    if (!o || o.to !== from) return
    if (m.k === 'ack') {
      o.acked = Math.max(o.acked, Math.min(m.got, o.chunks))
      o.low = Math.max(o.low, Math.min(m.low, o.chunks))
    }
    this.arm(o, () => this.finishOut(o, false, 'The transfer stalled'))
    this.on.progress(o.tid, o.acked * CHUNK, o.file.size)
    if (o.acked >= o.chunks) this.finishOut(o, true)
    else void this.pump(o)
  }

  async onFrame(from: number, sealed: Uint8Array) {
    const key = this.wire.key()
    if (!key) return
    let plain: Uint8Array
    try { plain = await unseal(key, sealed) } catch { return }
    if (plain.length < 12) return
    const tid = tidHex(plain)
    const idx = new DataView(plain.buffer, plain.byteOffset + 8, 4).getUint32(0)
    const i = this.ins.get(tid)
    if (!i || i.from !== from || idx >= i.parts.length) return
    // A duplicate means the sender is resending after a gap: tell it where we are.
    if (i.parts[idx]) return this.ack(tid, i)
    const data = plain.slice(12).buffer
    const expected = idx === i.parts.length - 1 ? i.offer.size - idx * CHUNK : CHUNK
    if (data.byteLength !== expected) return
    i.parts[idx] = data
    i.count++
    i.bytes += data.byteLength
    while (i.parts[i.low]) i.low++
    this.armIn(tid, i)
    this.on.progress(tid, i.bytes, i.offer.size)
    if (i.count === i.parts.length) this.complete(tid, i)
    else if (i.count % ACK_EVERY === 0) this.ack(tid, i)
  }

  private ack(tid: string, i: In) {
    this.wire.control(i.from, { k: 'ack', tid, got: i.count, low: i.low })
  }

  private complete(tid: string, i: In) {
    this.ack(tid, i)
    const file = new File(i.parts as ArrayBuffer[], i.offer.name, { type: i.offer.type || 'application/octet-stream' })
    clearTimeout(i.stall)
    this.ins.delete(tid)
    this.on.received(tid, file)
  }

  private async pump(o: Out) {
    if (o.pumping) return
    o.pumping = true
    try {
      const key = this.wire.key()
      while (key && this.outs.has(o.tid) && o.next < o.chunks && o.next - o.acked < WINDOW) {
        const idx = o.next
        const head = new Uint8Array(12)
        head.set(tidBytes(o.tid))
        new DataView(head.buffer).setUint32(8, idx)
        const body = new Uint8Array(await readSlice(o.file.slice(idx * CHUNK, (idx + 1) * CHUNK)))
        const plain = new Uint8Array(12 + body.length)
        plain.set(head)
        plain.set(body, 12)
        const frame = await seal(key, plain, HEAD)
        // No path right now (reconnecting): keep the chunk and retry shortly.
        if (!this.wire.frame(o.to, frame)) { setTimeout(() => void this.pump(o), 500); break }
        o.next++
      }
    } catch {
      this.finishOut(o, false, 'Could not read the file')
    } finally {
      o.pumping = false
    }
  }

  private arm(o: Out, onStall: () => void) {
    clearTimeout(o.stall)
    clearTimeout(o.nudge)
    o.stall = setTimeout(onStall, STALL_MS)
    o.nudge = setTimeout(() => {
      if (!this.outs.has(o.tid) || o.next <= o.low) return
      o.next = o.low
      void this.pump(o)
    }, NUDGE_MS)
  }

  private armIn(tid: string, i: In) {
    clearTimeout(i.stall)
    i.stall = setTimeout(() => this.finishIn(tid, 'The transfer stalled'), STALL_MS)
  }

  private finishOut(o: Out, ok: boolean, reason?: string) {
    if (!this.outs.delete(o.tid)) return
    clearTimeout(o.stall)
    clearTimeout(o.nudge)
    this.on.sent(o.tid, ok, reason)
  }

  private finishIn(tid: string, reason: string) {
    const i = this.ins.get(tid)
    if (!i) return
    clearTimeout(i.stall)
    this.ins.delete(tid)
    this.on.failed(tid, reason)
  }
}
