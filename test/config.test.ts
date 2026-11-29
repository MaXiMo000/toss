import assert from 'node:assert/strict'
import { test } from 'node:test'
import { loadConfig } from '../server/config.ts'

test('a blank ORIGIN falls back to the Render URL and turns on HTTPS mode', () => {
  const cfg = loadConfig({ ORIGIN: '', RENDER_EXTERNAL_URL: 'https://toss.onrender.com', ICE_SERVERS: '' })
  assert.deepEqual(cfg.origins, ['https://toss.onrender.com'])
  assert.equal(cfg.secure, true)
  assert.ok(cfg.iceServers.length > 0)
})

test('rejects malformed settings', () => {
  assert.throws(() => loadConfig({ ORIGIN: 'toss.example.com' }))
  assert.throws(() => loadConfig({ ICE_SERVERS: '{"urls":"stun:x"}' }))
})
