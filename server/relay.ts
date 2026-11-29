// The relay: groups sockets into rooms and forwards encrypted frames between
// members. It stores nothing and cannot read anything it forwards.
import { randomInt } from 'node:crypto'
import type { IncomingMessage } from 'node:http'
import { WebSocketServer, type RawData, type WebSocket } from 'ws'
import {
  CODE_TTL_MS, JOIN_CODE, MAX_BLOB, MAX_FRAME, MAX_PEERS, ROOM_ID,
  type ClientMsg, type ErrorReason, type ServerMsg,
} from '../shared/protocol.ts'
import { ConnectionCounter, RateLimiter } from './limits.ts'

interface Peer {
  id: number
  ws: WebSocket
  ip: string
  room?: string
  meta: string
  /** Host this socket asked to join through a code; only that host may admit it. */
  knocking?: number
  code?: string
  alive: boolean
  /** Text-message budget for the current second. */
  budget: number
}

export interface RelayOptions {
  /** Origins allowed to open a socket; empty allows any (tests, local dev). */
  origins: string[]
  /** Reads the client address; depends on the proxy setup. */
  clientIp: (req: IncomingMessage) => string
}

const HEARTBEAT_MS = 25_000
/** A target this far behind means the sender is flooding: drop the sender. */
const MAX_BACKLOG = 8 * 1024 * 1024
const MSGS_PER_SECOND = 60

export function createRelay(opts: RelayOptions) {
  const peers = new Map<number, Peer>()
  const rooms = new Map<string, Set<number>>()
  const codes = new Map<string, { host: number; expires: number }>()
  const perIp = new ConnectionCounter(24)
  const redeemLimit = new RateLimiter(8, 60_000)
  const codeLimit = new RateLimiter(12, 60_000)

  const wss = new WebSocketServer({ noServer: true, maxPayload: MAX_FRAME, perMessageDeflate: false })

  const send = (p: Peer, m: ServerMsg) => { if (p.ws.readyState === p.ws.OPEN) p.ws.send(JSON.stringify(m)) }
  const fail = (p: Peer, reason: ErrorReason) => send(p, { t: 'error', reason })
  const roomPeers = (room: string) => [...(rooms.get(room) ?? [])].map((id) => peers.get(id)!)

  const newId = () => {
    let id: number
    do id = randomInt(1, 0xffffffff)
    while (peers.has(id))
    return id
  }

  const dropCode = (p: Peer) => {
    if (p.code) codes.delete(p.code)
    p.code = undefined
  }

  const leave = (p: Peer) => {
    dropCode(p)
    if (!p.room) return
    const members = rooms.get(p.room)!
    members.delete(p.id)
    if (members.size === 0) rooms.delete(p.room)
    else for (const o of roomPeers(p.room)) send(o, { t: 'leave', id: p.id })
    p.room = undefined
  }

  /** Same-room member, or undefined. */
  const mate = (p: Peer, id: number) => {
    const o = peers.get(id)
    return o && p.room && o.room === p.room && o !== p ? o : undefined
  }

  const onText = (p: Peer, m: ClientMsg) => {
    switch (m.t) {
      case 'hello': {
        leave(p)
        const members = rooms.get(m.room) ?? new Set<number>()
        if (members.size >= MAX_PEERS) return fail(p, 'room-full')
        const existing = roomPeers(m.room)
        members.add(p.id)
        rooms.set(m.room, members)
        p.room = m.room
        p.meta = m.meta
        p.knocking = undefined
        send(p, { t: 'welcome', id: p.id, peers: existing.map((o) => ({ id: o.id, meta: o.meta })) })
        for (const o of existing) send(o, { t: 'join', id: p.id, meta: p.meta })
        return
      }
      case 'msg': {
        const o = mate(p, m.to)
        if (o) send(o, { t: 'msg', from: p.id, data: m.data })
        return
      }
      case 'code': {
        if (!p.room) return fail(p, 'bad-request')
        if (!codeLimit.take(p.ip)) return fail(p, 'slow-down')
        dropCode(p)
        let code: string
        do code = String(randomInt(0, 1_000_000)).padStart(6, '0')
        while (codes.has(code))
        codes.set(code, { host: p.id, expires: Date.now() + CODE_TTL_MS })
        p.code = code
        return send(p, { t: 'code', code, ttl: CODE_TTL_MS })
      }
      case 'redeem': {
        if (!redeemLimit.take(p.ip)) return fail(p, 'slow-down')
        const c = codes.get(m.code)
        const host = c && c.expires > Date.now() ? peers.get(c.host) : undefined
        if (!host?.room) return fail(p, 'bad-code')
        // Single use: a code opens one knock, then it is gone.
        dropCode(host)
        p.knocking = host.id
        return send(host, { t: 'knock', from: p.id, name: m.name, pub: m.pub })
      }
      case 'admit':
      case 'deny': {
        const o = peers.get(m.to)
        if (!o || !p.room || o.knocking !== p.id) return
        o.knocking = undefined
        return send(o, m.t === 'admit' ? { t: 'admitted', data: m.data } : { t: 'denied' })
      }
    }
  }

  const onBinary = (p: Peer, buf: Buffer) => {
    if (buf.length < 5) return
    const o = mate(p, buf.readUInt32BE(0))
    if (!o) return
    if (o.ws.bufferedAmount > MAX_BACKLOG) return p.ws.close(1008, 'flooding')
    buf.writeUInt32BE(p.id, 0)
    o.ws.send(buf)
  }

  wss.on('connection', (ws: WebSocket, req: IncomingMessage, ip: string) => {
    const p: Peer = { id: newId(), ws, ip, meta: '', alive: true, budget: MSGS_PER_SECOND }
    peers.set(p.id, p)
    ws.on('pong', () => { p.alive = true })
    ws.on('message', (data: RawData, isBinary: boolean) => {
      const buf = Array.isArray(data) ? Buffer.concat(data) : Buffer.from(data as ArrayBuffer)
      if (isBinary) return onBinary(p, buf)
      if (--p.budget < 0) return ws.close(1008, 'too many messages')
      const m = parseClientMsg(buf.toString('utf8'))
      if (!m) return fail(p, 'bad-request')
      onText(p, m)
    })
    ws.on('close', () => {
      leave(p)
      for (const o of peers.values()) if (o.knocking === p.id) { o.knocking = undefined; send(o, { t: 'error', reason: 'host-gone' }) }
      peers.delete(p.id)
      perIp.release(ip)
    })
    ws.on('error', () => ws.terminate())
  })

  const timers = [
    setInterval(() => {
      for (const p of peers.values()) {
        if (!p.alive) { p.ws.terminate(); continue }
        p.alive = false
        p.ws.ping()
      }
      const now = Date.now()
      for (const [code, c] of codes) if (c.expires < now) { codes.delete(code); const h = peers.get(c.host); if (h) h.code = undefined }
    }, HEARTBEAT_MS),
    setInterval(() => { for (const p of peers.values()) p.budget = MSGS_PER_SECOND }, 1000),
  ]

  return {
    /** Hand an HTTP upgrade request to the relay (or reject it). */
    upgrade(req: IncomingMessage, socket: import('node:stream').Duplex, head: Buffer) {
      const origin = req.headers.origin
      if (opts.origins.length && (!origin || !opts.origins.includes(origin))) return reject(socket, 403)
      const ip = opts.clientIp(req)
      if (!perIp.acquire(ip)) return reject(socket, 429)
      wss.handleUpgrade(req, socket, head, (ws) => wss.emit('connection', ws, req, ip))
    },
    close() {
      for (const t of timers) clearInterval(t)
      for (const p of peers.values()) p.ws.terminate()
      wss.close()
    },
  }
}

function reject(socket: import('node:stream').Duplex, status: number) {
  socket.end(`HTTP/1.1 ${status} ${status === 403 ? 'Forbidden' : 'Too Many Requests'}\r\nConnection: close\r\n\r\n`)
}

const isStr = (v: unknown, max: number): v is string => typeof v === 'string' && v.length > 0 && v.length <= max
const isId = (v: unknown): v is number => Number.isInteger(v) && (v as number) > 0 && (v as number) <= 0xffffffff

/** Validates an untrusted control message; returns null for anything malformed. */
export function parseClientMsg(text: string): ClientMsg | null {
  let m: Record<string, unknown>
  try { m = JSON.parse(text) } catch { return null }
  if (!m || typeof m !== 'object') return null
  switch (m.t) {
    case 'hello': return typeof m.room === 'string' && ROOM_ID.test(m.room) && isStr(m.meta, 1024) ? { t: 'hello', room: m.room, meta: m.meta } : null
    case 'msg': return isId(m.to) && isStr(m.data, MAX_BLOB) ? { t: 'msg', to: m.to, data: m.data } : null
    case 'code': return { t: 'code' }
    case 'redeem':
      return typeof m.code === 'string' && JOIN_CODE.test(m.code) && isStr(m.name, 64) && isStr(m.pub, 200)
        ? { t: 'redeem', code: m.code, name: m.name, pub: m.pub } : null
    case 'admit': return isId(m.to) && isStr(m.data, 1024) ? { t: 'admit', to: m.to, data: m.data } : null
    case 'deny': return isId(m.to) ? { t: 'deny', to: m.to } : null
    default: return null
  }
}
