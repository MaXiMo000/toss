import assert from 'node:assert/strict'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { after, before, test } from 'node:test'
import WebSocket from 'ws'
import type { ServerMsg } from '../shared/protocol.ts'
import { parseClientMsg, createRelay } from '../server/relay.ts'

const ROOM = 'a'.repeat(32)
let server: Server
let relay: ReturnType<typeof createRelay>
let url: string

before(async () => {
  relay = createRelay({ origins: [], clientIp: (r) => r.socket.remoteAddress ?? '' })
  server = createServer()
  server.on('upgrade', (req, s, h) => relay.upgrade(req, s, h))
  await new Promise<void>((r) => server.listen(0, r))
  url = `ws://localhost:${(server.address() as AddressInfo).port}`
})
after(() => { relay.close(); server.close() })

/** A test client that queues every message it receives. */
async function client() {
  const ws = new WebSocket(url)
  const inbox: (ServerMsg | Buffer)[] = []
  const waiters: (() => void)[] = []
  ws.on('message', (d, bin) => {
    inbox.push(bin ? (d as Buffer) : JSON.parse(String(d)))
    waiters.splice(0).forEach((w) => w())
  })
  await new Promise((r) => ws.once('open', r))
  const next = async (): Promise<ServerMsg | Buffer> => {
    while (!inbox.length) await new Promise<void>((r) => waiters.push(r))
    return inbox.shift()!
  }
  return { ws, next, send: (m: object) => ws.send(JSON.stringify(m)) }
}

test('members of a room see each other and exchange messages', async () => {
  const a = await client()
  a.send({ t: 'hello', room: ROOM, meta: 'A' })
  const wa = (await a.next()) as Extract<ServerMsg, { t: 'welcome' }>
  assert.equal(wa.t, 'welcome')
  assert.deepEqual(wa.peers, [])

  const b = await client()
  b.send({ t: 'hello', room: ROOM, meta: 'B' })
  const wb = (await b.next()) as Extract<ServerMsg, { t: 'welcome' }>
  assert.deepEqual(wb.peers, [{ id: wa.id, meta: 'A' }])
  assert.deepEqual(await a.next(), { t: 'join', id: wb.id, meta: 'B' })

  b.send({ t: 'msg', to: wa.id, data: 'hi' })
  assert.deepEqual(await a.next(), { t: 'msg', from: wb.id, data: 'hi' })

  // Binary frames arrive with the sender's id in the header.
  const frame = Buffer.alloc(8)
  frame.writeUInt32BE(wa.id, 0)
  frame.write('data', 4)
  b.ws.send(frame)
  const got = (await a.next()) as Buffer
  assert.equal(got.readUInt32BE(0), wb.id)
  assert.equal(got.subarray(4).toString(), 'data')

  b.ws.close()
  assert.deepEqual(await a.next(), { t: 'leave', id: wb.id })
  a.ws.close()
})

test('frames never cross rooms', async () => {
  const a = await client()
  a.send({ t: 'hello', room: 'b'.repeat(32), meta: 'A' })
  const wa = (await a.next()) as Extract<ServerMsg, { t: 'welcome' }>
  const c = await client()
  c.send({ t: 'hello', room: 'c'.repeat(32), meta: 'C' })
  await c.next()
  c.send({ t: 'msg', to: wa.id, data: 'sneaky' })
  a.send({ t: 'code' })
  // The next thing A sees is its own code reply, not C's message.
  assert.equal(((await a.next()) as ServerMsg).t, 'code')
  a.ws.close(); c.ws.close()
})

test('join code: single use, needs the host to admit', async () => {
  const host = await client()
  host.send({ t: 'hello', room: 'd'.repeat(32), meta: 'H' })
  const wh = (await host.next()) as Extract<ServerMsg, { t: 'welcome' }>
  host.send({ t: 'code' })
  const { code } = (await host.next()) as Extract<ServerMsg, { t: 'code' }>
  assert.match(code, /^\d{6}$/)

  const guest = await client()
  guest.send({ t: 'redeem', code, name: 'Phone', pub: 'PUB' })
  const knock = (await host.next()) as Extract<ServerMsg, { t: 'knock' }>
  assert.equal(knock.t, 'knock')
  assert.equal(knock.name, 'Phone')

  // A second redeem of the same code fails.
  const intruder = await client()
  intruder.send({ t: 'redeem', code, name: 'X', pub: 'PUB' })
  assert.deepEqual(await intruder.next(), { t: 'error', reason: 'bad-code' })

  // Admit only reaches the socket that knocked on this host.
  host.send({ t: 'admit', to: knock.from, data: 'WRAPPED' })
  assert.deepEqual(await guest.next(), { t: 'admitted', data: 'WRAPPED' })
  assert.ok(wh.id)
  host.ws.close(); guest.ws.close(); intruder.ws.close()
})

test('rejects malformed control messages', () => {
  assert.equal(parseClientMsg('nope'), null)
  assert.equal(parseClientMsg(JSON.stringify({ t: 'hello', room: 'short', meta: 'x' })), null)
  assert.equal(parseClientMsg(JSON.stringify({ t: 'msg', to: -1, data: 'x' })), null)
  assert.equal(parseClientMsg(JSON.stringify({ t: 'redeem', code: '12345', name: 'a', pub: 'b' })), null)
  assert.equal(parseClientMsg(JSON.stringify({ t: 'admin' })), null)
  assert.deepEqual(parseClientMsg(JSON.stringify({ t: 'deny', to: 5 })), { t: 'deny', to: 5 })
})
