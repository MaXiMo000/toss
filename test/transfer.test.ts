import assert from 'node:assert/strict'
import { test } from 'node:test'
import { newSecret, openRoom, unwrapSecret, newExchange, wrapSecret, sealJson, unsealJson } from '../web/src/crypto.ts'
import { CHUNK, Transfers, validOffer, type Control, type TransferEvents } from '../web/src/transfer.ts'

/** Two engines wired back to back; `drop` decides which data frames get lost. */
async function pair(drop: (n: number) => boolean = () => false) {
  const room = await openRoom(newSecret())
  const done: { sent?: boolean; file?: File } = {}
  let frames = 0
  const events = (side: 'a' | 'b'): TransferEvents => ({
    progress() {},
    sent(_t, ok) { done.sent = ok },
    incoming() {},
    received(_t, file) { if (side === 'b') done.file = file },
    failed(_t, reason) { throw new Error(reason) },
  })
  let a: Transfers, b: Transfers
  const deliver = (to: Transfers, from: number, m: Control) => queueMicrotask(() => to.onControl(from, structuredClone(m)))
  a = new Transfers({
    key: () => room.key,
    control: (_to, m) => deliver(b, 1, m),
    frame: (_to, f) => { if (!drop(frames++)) void b.onFrame(1, f.subarray(4)); return true },
  }, events('a'))
  b = new Transfers({ key: () => room.key, control: (_to, m) => deliver(a, 2, m), frame: () => true }, events('b'))
  return { a, done }
}

const until = async (ok: () => boolean, ms = 10_000) => {
  const end = Date.now() + ms
  while (!ok()) {
    if (Date.now() > end) throw new Error('timed out')
    await new Promise((r) => setTimeout(r, 10))
  }
}

test('a multi-chunk file arrives byte for byte', async () => {
  const bytes = new Uint8Array(CHUNK * 5 + 123).map((_, i) => (i * 31) & 255)
  const { a, done } = await pair()
  a.send(2, new File([bytes], 'photo.jpg', { type: 'image/jpeg' }), { speed: 1, spin: 0 })
  await until(() => !!done.file && done.sent === true)
  assert.equal(done.file!.name, 'photo.jpg')
  assert.equal(done.file!.type, 'image/jpeg')
  assert.deepEqual(new Uint8Array(await done.file!.arrayBuffer()), bytes)
})

test('lost chunks are resent and the file still completes', async () => {
  const bytes = new Uint8Array(CHUNK * 8).map((_, i) => i & 255)
  const { a, done } = await pair((n) => n === 2 || n === 3)
  a.send(2, new File([bytes], 'clip.mp4'), { speed: 1, spin: 0 })
  await until(() => !!done.file, 15_000)
  assert.deepEqual(new Uint8Array(await done.file!.arrayBuffer()), bytes)
})

test('empty files complete', async () => {
  const { a, done } = await pair()
  a.send(2, new File([], 'empty.txt'), { speed: 0, spin: 0 })
  await until(() => !!done.file && done.sent === true)
  assert.equal(done.file!.size, 0)
})

test('offers are validated', () => {
  const ok = { k: 'offer', tid: 'ab'.repeat(8), name: 'a.png', size: 10, type: 'image/png', fling: { speed: 1, spin: 0 } }
  assert.ok(validOffer(ok))
  assert.ok(!validOffer({ ...ok, size: -1 }))
  assert.ok(!validOffer({ ...ok, tid: 'nope' }))
  assert.ok(!validOffer({ ...ok, thumb: 'javascript:alert(1)' }))
})

test('room secrets: same secret, same room; code handover round-trips', async () => {
  const secret = newSecret()
  const [r1, r2] = await Promise.all([openRoom(secret), openRoom(secret)])
  assert.equal(r1.id, r2.id)
  assert.match(r1.id, /^[0-9a-f]{32}$/)
  assert.deepEqual(await unsealJson(r2.key, await sealJson(r1.key, { hi: 1 })), { hi: 1 })

  const guest = await newExchange()
  const wrapped = await wrapSecret(secret, guest.pub)
  assert.deepEqual(await unwrapSecret(guest.pair, wrapped), secret)
  const other = await openRoom(newSecret())
  await assert.rejects(unsealJson(other.key, await sealJson(r1.key, 1)))
})

test('game events are validated', async () => {
  const { validGameEvent } = await import('../web/src/game.ts')
  assert.ok(validGameEvent({ t: 'ball', to: 'abcd', vx: 0.5, vy: -1.2, spin: 2, rally: 3 }))
  assert.ok(validGameEvent({ t: 'miss', rally: 0 }))
  assert.ok(validGameEvent({ t: 'miss', rally: 4, by: 'abcd' }))
  assert.ok(!validGameEvent({ t: 'miss', rally: 4, by: 7 }))
  assert.ok(validGameEvent({ t: 'here', holding: false, score: 3 }))
  assert.ok(!validGameEvent({ t: 'in', score: 99 }))
  assert.ok(!validGameEvent({ t: 'in' }))
  assert.ok(!validGameEvent({ t: 'ball', to: 'abcd', vx: 99, vy: 0, spin: 0, rally: 1 }))
  assert.ok(!validGameEvent({ t: 'ball', to: 'abcd', vx: NaN, vy: 0, spin: 0, rally: 1 }))
  assert.ok(!validGameEvent({ t: 'got', rally: -1 }))
  assert.ok(!validGameEvent({ t: 'reset' }))
})
