// Ties the relay link, direct channels, encryption and transfers together
// into "this device and the other devices in its room".
import type { ServerMsg } from '../../shared/protocol.ts'
import {
  fromB64Url, newExchange, newSecret, openRoom, sealJson, toB64Url, unsealJson, unwrapSecret, wrapSecret, type Room,
} from './crypto.ts'
import { identity, loadSecret, saveName, saveSecret, type Identity, type Kind } from './device.ts'
import { Direct, type RtcSignal } from './direct.ts'
import { validGameEvent, type GameEvent } from './game.ts'
import { Link } from './link.ts'
import { Transfers, validOffer, type Control, type Fling, type Offer, type Preview } from './transfer.ts'

export interface Peer { id: number; dev: string; name: string; kind: Kind; direct: boolean }
export interface Knock { from: number; name: string; pub: string }
/** What another device's hand is doing: lifting a print, aiming it (at which device), or putting it down. */
export type HandPhase = 'lift' | 'aim' | 'drop'

export interface SessionEvents {
  peers(list: Peer[]): void
  online(on: boolean): void
  code(code: string, expiresAt: number): void
  knock(k: Knock): void
  joined(result: 'ok' | 'denied' | 'bad-code' | 'slow-down' | 'gone'): void
  incoming(from: Peer, offer: Offer): void
  hand(from: Peer, phase: HandPhase, atMe: boolean): void
  game(from: Peer, e: GameEvent): void
  progress(tid: string, done: number, total: number): void
  received(tid: string, file: File): void
  sent(tid: string, ok: boolean, reason?: string): void
  failed(tid: string, reason: string): void
}

type PeerMsg = Control | { k: 'rtc'; s: RtcSignal } | { k: 'meta'; dev: string; name: string; kind: Kind } | { k: 'hand'; phase: HandPhase; at?: string } | { k: 'game'; e: GameEvent }

const KINDS: Kind[] = ['phone', 'tablet', 'laptop', 'desktop']

export class Session {
  readonly me: Identity
  room?: Room
  myId = 0
  private peers: Peer[] = []
  private readonly link: Link
  private readonly direct: Direct
  readonly transfers: Transfers
  private readonly on: SessionEvents
  private pendingJoin?: CryptoKeyPair
  private outbox: Promise<void> = Promise.resolve()

  constructor(on: SessionEvents) {
    this.on = on
    this.me = identity()
    this.link = new Link({
      open: () => void this.hello(),
      close: () => { this.on.online(false); this.dropAll() },
      msg: (m) => void this.onServer(m),
      frame: (from, payload) => void this.transfers.onFrame(from, payload),
    })
    this.direct = new Direct(
      (to, s) => this.tell(to, { k: 'rtc', s }),
      (from, bytes) => void this.transfers.onFrame(from, bytes),
      (peer) => this.patch(peer, { direct: this.direct.isDirect(peer) }),
    )
    this.transfers = new Transfers({
      key: () => this.room?.key,
      control: (to, m) => this.tell(to, m),
      frame: (to, frame) => {
        const dc = this.direct.channel(to)
        if (dc) { dc.send(frame.subarray(4)); return true }
        return this.link.sendFrame(to, frame)
      },
    }, {
      progress: (...a) => this.on.progress(...a),
      sent: (...a) => this.on.sent(...a),
      incoming: (from, offer) => { const p = this.peer(from); if (p) this.on.incoming(p, offer) },
      received: (...a) => this.on.received(...a),
      failed: (...a) => this.on.failed(...a),
    })
  }

  async start() {
    fetch('/config').then((r) => r.json()).then((c) => { if (Array.isArray(c.iceServers)) this.direct.setIce(c.iceServers) }).catch(() => {})
    // A link like /#k=… carries the room secret; take it, then wipe it from the address bar and history.
    const fromLink = /[#&]k=([\w-]{43})/.exec(location.hash)?.[1]
    if (fromLink) history.replaceState(null, '', location.pathname + location.search)
    const stored = loadSecret()
    let secret: Uint8Array<ArrayBuffer> | undefined
    try { secret = fromB64Url(fromLink ?? stored ?? '') } catch { secret = undefined }
    await this.useRoom(secret?.length === 32 ? secret : newSecret())
    this.link.connect()
  }

  inviteLink() { return `${location.origin}/#k=${toB64Url(this.room!.secret)}` }

  list() { return this.peers.slice() }
  peer(id: number) { return this.peers.find((p) => p.id === id) }

  rename(name: string) {
    const clean = name.replace(/\s+/g, ' ').trim().slice(0, 32)
    if (!clean || clean === this.me.name) return
    this.me.name = clean
    saveName(clean)
    for (const p of this.peers) this.tellMeta(p.id)
  }

  requestCode() { this.link.send({ t: 'code' }) }

  async redeem(code: string) {
    const ex = await newExchange()
    this.pendingJoin = ex.pair
    this.link.send({ t: 'redeem', code, name: this.me.name, pub: ex.pub })
  }

  async answer(k: Knock, allow: boolean) {
    if (!allow || !this.room) return this.link.send({ t: 'deny', to: k.from })
    this.link.send({ t: 'admit', to: k.from, data: await wrapSecret(this.room.secret, k.pub) })
  }

  /** Leave every device behind and start an empty room. */
  async startOver() {
    await this.useRoom(newSecret())
    await this.hello()
  }

  send(to: number, file: File, fling: Fling, preview?: Preview) { return this.transfers.send(to, file, fling, preview) }

  /** Tells every device what this hand is doing, so they can show it live. `at` is the aimed device. */
  hand(phase: HandPhase, at?: string) {
    for (const p of this.peers) this.tell(p.id, { k: 'hand', phase, at })
  }

  /** Game events go to everyone, so every screen knows who has the ball. */
  game(e: GameEvent) {
    for (const p of this.peers) this.tell(p.id, { k: 'game', e })
  }

  private async useRoom(secret: Uint8Array<ArrayBuffer>) {
    this.dropAll()
    this.room = await openRoom(secret)
    saveSecret(toB64Url(secret))
  }

  private async hello() {
    if (!this.room || !this.link.open) return
    const meta = await sealJson(this.room.key, { dev: this.me.dev, name: this.me.name, kind: this.me.kind })
    this.link.send({ t: 'hello', room: this.room.id, meta })
  }

  private async onServer(m: ServerMsg) {
    switch (m.t) {
      case 'welcome':
        this.dropAll()
        this.myId = m.id
        for (const p of m.peers) await this.addPeer(p.id, p.meta)
        // Online means "in the room": the server only issues join codes to members.
        this.on.online(true)
        return
      case 'join':
        await this.addPeer(m.id, m.meta)
        // The server keeps only the meta from hello; send our current name directly.
        this.tellMeta(m.id)
        return
      case 'leave': return this.removePeer(m.id)
      case 'msg': return this.onPeerMsg(m.from, m.data)
      case 'code': return this.on.code(m.code, Date.now() + m.ttl)
      case 'knock': return this.on.knock({ from: m.from, name: m.name.slice(0, 32), pub: m.pub })
      case 'admitted': {
        const pair = this.pendingJoin
        this.pendingJoin = undefined
        if (!pair) return
        try {
          await this.useRoom(await unwrapSecret(pair, m.data))
          await this.hello()
          this.on.joined('ok')
        } catch {
          this.on.joined('bad-code')
        }
        return
      }
      case 'denied': this.pendingJoin = undefined; return this.on.joined('denied')
      case 'error':
        if (m.reason === 'bad-code' || m.reason === 'slow-down') this.on.joined(m.reason)
        else if (m.reason === 'host-gone') this.on.joined('gone')
        return
    }
  }

  private async decode(data: string): Promise<Record<string, unknown> | null> {
    try {
      const v = await unsealJson(this.room!.key, data)
      return v && typeof v === 'object' ? (v as Record<string, unknown>) : null
    } catch {
      return null
    }
  }

  private async addPeer(id: number, meta: string) {
    const m = await this.decode(meta)
    // Our own previous socket (after a reload) can linger until the server's heartbeat drops it.
    if (!m || typeof m.dev !== 'string' || typeof m.name !== 'string' || m.dev === this.me.dev) return
    // The same browser tab reconnected before its old socket timed out: replace it in place.
    const ghost = this.peers.find((p) => p.dev === m.dev)
    const peer: Peer = { id, dev: m.dev, name: m.name.slice(0, 32), kind: KINDS.includes(m.kind as Kind) ? (m.kind as Kind) : 'desktop', direct: false }
    if (ghost) {
      this.transfers.peerGone(ghost.id)
      this.direct.stop(ghost.id)
      this.peers[this.peers.indexOf(ghost)] = peer
    } else {
      this.peers.push(peer)
    }
    this.on.peers(this.list())
    this.direct.start(id, this.myId < id)
  }

  private removePeer(id: number) {
    const before = this.peers.length
    this.peers = this.peers.filter((p) => p.id !== id)
    this.transfers.peerGone(id)
    this.direct.stop(id)
    if (this.peers.length !== before) this.on.peers(this.list())
  }

  private dropAll() {
    for (const p of this.peers) { this.transfers.peerGone(p.id); this.direct.stop(p.id) }
    if (this.peers.length) { this.peers = []; this.on.peers([]) }
  }

  private patch(id: number, change: Partial<Peer>) {
    const p = this.peer(id)
    if (!p) return
    Object.assign(p, change)
    this.on.peers(this.list())
  }

  private async onPeerMsg(from: number, data: string) {
    if (!this.peer(from)) return
    const m = await this.decode(data)
    if (!m) return
    switch (m.k) {
      case 'rtc': return this.direct.handle(from, m.s as RtcSignal)
      case 'hand': {
        const p = this.peer(from)
        if (p && (m.phase === 'lift' || m.phase === 'aim' || m.phase === 'drop')) this.on.hand(p, m.phase, m.at === this.me.dev)
        return
      }
      case 'game': {
        const p = this.peer(from)
        if (p && validGameEvent(m.e)) this.on.game(p, m.e)
        return
      }
      case 'meta':
        if (typeof m.name === 'string' && m.name.trim()) this.patch(from, { name: m.name.slice(0, 32) })
        return
      case 'offer': if (!validOffer(m)) return; break
      case 'accept': case 'cancel': if (typeof m.tid !== 'string') return; break
      case 'ack': if (typeof m.tid !== 'string' || !Number.isInteger(m.got) || !Number.isInteger(m.low)) return; break
      default: return
    }
    this.transfers.onControl(from, m as unknown as Control)
  }

  private tellMeta(to: number) {
    this.tell(to, { k: 'meta', dev: this.me.dev, name: this.me.name, kind: this.me.kind })
  }

  /** Encrypts and sends in call order (WebRTC signalling breaks if an answer overtakes its offer). */
  private tell(to: number, m: PeerMsg) {
    if (!this.room) return
    const key = this.room.key
    this.outbox = this.outbox.then(() => sealJson(key, m)).then((data) => this.link.send({ t: 'msg', to, data }), () => {})
  }
}
