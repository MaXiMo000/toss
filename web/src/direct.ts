// Direct device-to-device channels over WebRTC. They are a speed-up only:
// when a channel can't be opened (strict NATs, old browsers), frames keep
// going through the relay, already encrypted either way.

export interface RtcSignal { sdp?: RTCSessionDescriptionInit; ice?: RTCIceCandidateInit }

interface Conn { pc: RTCPeerConnection; dc?: RTCDataChannel; queued: RTCIceCandidateInit[]; timer: ReturnType<typeof setTimeout> }

const OPEN_TIMEOUT_MS = 12_000

export class Direct {
  private conns = new Map<number, Conn>()
  private ice: RTCIceServer[] = []
  private readonly signal: (to: number, s: RtcSignal) => void
  private readonly onFrame: (from: number, bytes: Uint8Array) => void
  private readonly onChange: (peer: number) => void

  constructor(signal: Direct['signal'], onFrame: Direct['onFrame'], onChange: Direct['onChange']) {
    this.signal = signal
    this.onFrame = onFrame
    this.onChange = onChange
  }

  static get supported() { return typeof RTCPeerConnection === 'function' }

  setIce(servers: RTCIceServer[]) { this.ice = servers }

  /** The lower id offers, so the two sides never both offer. */
  start(peer: number, initiator: boolean) {
    if (!Direct.supported || !initiator || this.conns.has(peer)) return
    const c = this.create(peer)
    this.attach(peer, c, c.pc.createDataChannel('toss'))
    c.pc.createOffer()
      .then((o) => c.pc.setLocalDescription(o))
      .then(() => this.signal(peer, { sdp: c.pc.localDescription!.toJSON() }))
      .catch(() => this.stop(peer))
  }

  async handle(from: number, s: RtcSignal) {
    if (!Direct.supported) return
    try {
      if (s.sdp?.type === 'offer') {
        this.stop(from)
        const c = this.create(from)
        await c.pc.setRemoteDescription(s.sdp)
        await c.pc.setLocalDescription(await c.pc.createAnswer())
        this.signal(from, { sdp: c.pc.localDescription!.toJSON() })
        this.flush(c)
        return
      }
      const c = this.conns.get(from)
      if (!c) return
      if (s.sdp?.type === 'answer') {
        await c.pc.setRemoteDescription(s.sdp)
        this.flush(c)
      } else if (s.ice) {
        if (c.pc.remoteDescription) await c.pc.addIceCandidate(s.ice)
        else c.queued.push(s.ice)
      }
    } catch {
      this.stop(from)
    }
  }

  /** An open channel with room in its buffer, or undefined (use the relay). */
  channel(peer: number) {
    const dc = this.conns.get(peer)?.dc
    return dc && dc.readyState === 'open' && dc.bufferedAmount < 2 * 1024 * 1024 ? dc : undefined
  }

  isDirect(peer: number) { return this.conns.get(peer)?.dc?.readyState === 'open' }

  stop(peer: number) {
    const c = this.conns.get(peer)
    if (!c) return
    this.conns.delete(peer)
    clearTimeout(c.timer)
    try { c.dc?.close(); c.pc.close() } catch { /* already closed */ }
    this.onChange(peer)
  }

  private create(peer: number): Conn {
    const pc = new RTCPeerConnection({ iceServers: this.ice })
    const c: Conn = { pc, queued: [], timer: setTimeout(() => { if (!this.isDirect(peer)) this.stop(peer) }, OPEN_TIMEOUT_MS) }
    this.conns.set(peer, c)
    pc.onicecandidate = (e) => { if (e.candidate) this.signal(peer, { ice: e.candidate.toJSON() }) }
    pc.oniceconnectionstatechange = () => {
      if (pc.iceConnectionState === 'failed' || pc.iceConnectionState === 'closed') this.stop(peer)
    }
    pc.ondatachannel = (e) => this.attach(peer, c, e.channel)
    return c
  }

  private attach(peer: number, c: Conn, dc: RTCDataChannel) {
    c.dc = dc
    dc.binaryType = 'arraybuffer'
    dc.onopen = () => this.onChange(peer)
    dc.onclose = () => { if (this.conns.get(peer) === c) this.stop(peer) }
    dc.onmessage = (e) => { if (e.data instanceof ArrayBuffer) this.onFrame(peer, new Uint8Array(e.data)) }
  }

  private flush(c: Conn) {
    for (const ice of c.queued.splice(0)) c.pc.addIceCandidate(ice).catch(() => {})
  }
}
