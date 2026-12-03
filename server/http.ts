// Static file serving, security headers and the two small JSON endpoints.
import { createReadStream } from 'node:fs'
import { readFile, stat } from 'node:fs/promises'
import type { IncomingMessage, ServerResponse } from 'node:http'
import { extname, join, normalize, sep } from 'node:path'
import type { Config } from './config.ts'

const TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.webmanifest': 'application/manifest+json',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
}

function securityHeaders(res: ServerResponse, host: string, secure: boolean) {
  // Older Safari does not let 'self' cover WebSocket URLs, so name them.
  const ws = secure ? `wss://${host}` : `ws://${host}`
  res.setHeader('Content-Security-Policy', [
    "default-src 'self'", "script-src 'self'", "style-src 'self'", "font-src 'self'",
    "img-src 'self' data: blob:", "media-src 'self' blob:", `connect-src 'self' ${ws}`,
    "object-src 'none'", "base-uri 'none'", "form-action 'none'", "frame-ancestors 'none'",
  ].join('; '))
  res.setHeader('X-Content-Type-Options', 'nosniff')
  res.setHeader('Referrer-Policy', 'no-referrer')
  res.setHeader('X-Frame-Options', 'DENY')
  res.setHeader('Cross-Origin-Opener-Policy', 'same-origin')
  res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), payment=(), usb=()')
  if (secure) res.setHeader('Strict-Transport-Security', 'max-age=63072000; includeSubDomains')
}

export function createHandler(cfg: Config) {
  const root = normalize(cfg.staticDir) + sep
  const iceJson = JSON.stringify({ iceServers: cfg.iceServers })
  const shell = join(root, 'index.html')
  let template: Promise<string> | undefined

  return async (req: IncomingMessage, res: ServerResponse) => {
    const host = /^[\w.:[\]-]+$/.test(req.headers.host ?? '') ? req.headers.host! : 'localhost'
    securityHeaders(res, host, cfg.secure)
    // Shares are handled on the device by the service worker. If it isn't running yet,
    // the share still opens the app instead of an error page (the shared data is not kept).
    if (req.method === 'POST' && req.url?.split('?')[0] === '/share') {
      req.resume()
      res.writeHead(303, { Location: '/' }).end()
      return
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { Allow: 'GET, HEAD' }).end()
      return
    }
    let path: string
    try {
      path = decodeURIComponent((req.url ?? '/').split('?')[0]!)
    } catch {
      res.writeHead(400).end()
      return
    }

    if (path === '/health') return json(res, { ok: true })
    if (path === '/config') return json(res, iceJson)

    let file = normalize(join(root, path))
    if (!file.startsWith(root)) {
      res.writeHead(400).end()
      return
    }
    let info = await stat(file).catch(() => null)
    if (!info?.isFile()) {
      // Single-page app: every unknown path is the app shell.
      file = join(root, 'index.html')
      info = await stat(file).catch(() => null)
      if (!info) {
        res.writeHead(404, { 'Content-Type': 'text/plain' }).end('Not built yet: run npm run build')
        return
      }
    }
    if (file === shell) {
      // Link previews need absolute URLs, so the page gets the site's own address.
      template ??= readFile(shell, 'utf8')
      const site = cfg.origins[0] ?? `${cfg.secure ? 'https' : 'http'}://${host}`
      const html = (await template).replace(/__SITE__/g, site)
      res.writeHead(200, { 'Content-Type': TYPES['.html']!, 'Cache-Control': 'no-cache', 'Content-Length': Buffer.byteLength(html) })
      res.end(req.method === 'HEAD' ? undefined : html)
      return
    }
    const immutable = file.startsWith(join(root, 'assets') + sep)
    res.writeHead(200, {
      'Content-Type': TYPES[extname(file)] ?? 'application/octet-stream',
      'Content-Length': info.size,
      'Cache-Control': immutable ? 'public, max-age=31536000, immutable' : 'no-cache',
    })
    if (req.method === 'HEAD') res.end()
    else createReadStream(file).pipe(res)
  }
}

function json(res: ServerResponse, body: object | string) {
  res.writeHead(200, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' })
  res.end(typeof body === 'string' ? body : JSON.stringify(body))
}
