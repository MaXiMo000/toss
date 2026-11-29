// Reads settings from the environment once at startup and fails fast on bad values.
import type { IncomingMessage } from 'node:http'

export interface Config {
  port: number
  /** Allowed page origins for WebSocket connections; empty means any. */
  origins: string[]
  secure: boolean
  /** Number of proxies in front of the server whose X-Forwarded-For entries we trust. */
  trustProxy: number
  iceServers: { urls: string | string[]; username?: string; credential?: string }[]
  staticDir: string
}

export class ConfigError extends Error {}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): Config {
  const port = Number(env.PORT ?? 8790)
  if (!Number.isInteger(port) || port < 1 || port > 65535) throw new ConfigError('PORT must be a port number')

  // Render sets RENDER_EXTERNAL_URL to the service's public URL; a blank ORIGIN falls back to it.
  const originList = env.ORIGIN || env.RENDER_EXTERNAL_URL || ''
  const origins = originList.split(',').map((o) => o.trim().replace(/\/$/, '')).filter(Boolean)
  for (const o of origins) if (!/^https?:\/\/[^/]+$/.test(o)) throw new ConfigError(`ORIGIN entry is not an origin: ${o}`)

  const trustProxy = Number(env.TRUST_PROXY ?? 0)
  if (!Number.isInteger(trustProxy) || trustProxy < 0) throw new ConfigError('TRUST_PROXY must be a whole number of proxy hops')

  let iceServers: Config['iceServers'] = [{ urls: ['stun:stun.l.google.com:19302', 'stun:stun.cloudflare.com:3478'] }]
  if (env.ICE_SERVERS) {
    try {
      iceServers = JSON.parse(env.ICE_SERVERS)
      if (!Array.isArray(iceServers)) throw new Error()
    } catch {
      throw new ConfigError('ICE_SERVERS must be a JSON array of RTCIceServer objects')
    }
  }

  return {
    port,
    origins,
    secure: origins.length > 0 && origins.every((o) => o.startsWith('https://')),
    trustProxy,
    iceServers,
    staticDir: env.STATIC_DIR ?? 'dist',
  }
}

/** Client address, honouring only the proxy hops we were told to trust. */
export const clientIp = (trustProxy: number) => (req: IncomingMessage): string => {
  const direct = req.socket.remoteAddress ?? 'unknown'
  if (!trustProxy) return direct
  const hops = String(req.headers['x-forwarded-for'] ?? '').split(',').map((s) => s.trim()).filter(Boolean)
  return hops[hops.length - trustProxy] ?? direct
}
