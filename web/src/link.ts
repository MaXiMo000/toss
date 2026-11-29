// The WebSocket to the relay: reconnects on its own and reports what arrives.
import type { ClientMsg, ServerMsg } from '../../shared/protocol.ts'

export interface LinkEvents {
  open(): void
  close(): void
  msg(m: ServerMsg): void
  frame(from: number, payload: Uint8Array): void
}

export class Link {
  private ws?: WebSocket
  private retry = 0
  private timer?: ReturnType<typeof setTimeout>
  private readonly on: LinkEvents

  constructor(on: LinkEvents) {
    this.on = on
    // Phones freeze background tabs; reconnect the moment the page is visible again.
    document.addEventListener('visibilitychange', () => { if (!document.hidden && !this.open) this.connect() })
    addEventListener('online', () => { if (!this.open) this.connect() })
  }

  get open() { return this.ws?.readyState === WebSocket.OPEN }
  get backlog() { return this.ws?.bufferedAmount ?? 0 }

  connect() {
    clearTimeout(this.timer)
    if (this.ws && this.ws.readyState <= WebSocket.OPEN) return
    const ws = new WebSocket(`${location.protocol === 'https:' ? 'wss' : 'ws'}://${location.host}/ws`)
    ws.binaryType = 'arraybuffer'
    this.ws = ws
    ws.onopen = () => { this.retry = 0; this.on.open() }
    ws.onmessage = (e) => {
      if (typeof e.data === 'string') {
        try { this.on.msg(JSON.parse(e.data)) } catch { /* ignore malformed */ }
        return
      }
      const buf = new Uint8Array(e.data as ArrayBuffer)
      if (buf.length > 4) this.on.frame(new DataView(buf.buffer).getUint32(0), buf.subarray(4))
    }
    ws.onclose = () => {
      if (this.ws !== ws) return
      this.on.close()
      const wait = Math.min(8000, 400 * 2 ** this.retry++) * (0.7 + Math.random() * 0.6)
      this.timer = setTimeout(() => this.connect(), wait)
    }
  }

  send(m: ClientMsg) { if (this.open) this.ws!.send(JSON.stringify(m)) }

  /** `frame` must start with 4 spare bytes; the target id is written there. */
  sendFrame(to: number, frame: Uint8Array<ArrayBuffer>) {
    if (!this.open) return false
    new DataView(frame.buffer, frame.byteOffset).setUint32(0, to)
    this.ws!.send(frame)
    return true
  }
}
