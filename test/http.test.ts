import assert from 'node:assert/strict'
import { mkdtemp, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { loadConfig } from '../server/config.ts'
import { createHandler } from '../server/http.ts'

test('the app shell carries absolute link-preview URLs for the configured site', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'toss-http-'))
  await writeFile(join(dir, 'index.html'), '<meta property="og:image" content="__SITE__/og.jpg">')
  await writeFile(join(dir, 'og.jpg'), 'jpeg')
  const cfg = loadConfig({ ORIGIN: 'https://toss.example.com', STATIC_DIR: dir })
  const server = createServer((req, res) => void createHandler(cfg)(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  const base = `http://localhost:${(server.address() as AddressInfo).port}`
  try {
    for (const path of ['/', '/some/deep/link']) {
      const page = await fetch(base + path)
      assert.equal(await page.text(), '<meta property="og:image" content="https://toss.example.com/og.jpg">')
    }
    const img = await fetch(`${base}/og.jpg`)
    assert.equal(img.headers.get('content-type'), 'image/jpeg')
  } finally {
    server.close()
    await rm(dir, { recursive: true })
  }
})

test('a share that reaches the server opens the app instead of failing', async () => {
  const cfg = loadConfig({ STATIC_DIR: tmpdir() })
  const server = createServer((req, res) => void createHandler(cfg)(req, res))
  await new Promise<void>((r) => server.listen(0, r))
  try {
    const res = await fetch(`http://localhost:${(server.address() as AddressInfo).port}/share`, { method: 'POST', body: 'x', redirect: 'manual' })
    assert.equal(res.status, 303)
    assert.equal(res.headers.get('location'), '/')
  } finally {
    server.close()
  }
})
