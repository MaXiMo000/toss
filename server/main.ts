// Entry point: one HTTP server that serves the app and upgrades /ws to the relay.
import { createServer } from 'node:http'
import { clientIp, ConfigError, loadConfig } from './config.ts'
import { createHandler } from './http.ts'
import { createRelay } from './relay.ts'

let cfg
try {
  cfg = loadConfig()
} catch (e) {
  if (e instanceof ConfigError) {
    console.error(`Config error: ${e.message}`)
    process.exit(1)
  }
  throw e
}

const relay = createRelay({ origins: cfg.origins, clientIp: clientIp(cfg.trustProxy) })
const handle = createHandler(cfg)
const server = createServer((req, res) => {
  handle(req, res).catch(() => { if (!res.headersSent) res.writeHead(500); res.end() })
})
server.on('upgrade', (req, socket, head) => {
  if (req.url?.split('?')[0] !== '/ws') return socket.destroy()
  relay.upgrade(req, socket, head)
})
server.headersTimeout = 10_000
server.requestTimeout = 30_000

server.listen(cfg.port, () => console.log(`Toss listening on http://localhost:${cfg.port}`))

const shutdown = () => {
  relay.close()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(0), 3000).unref()
}
process.on('SIGTERM', shutdown)
process.on('SIGINT', shutdown)
