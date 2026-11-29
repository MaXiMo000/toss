// Wire protocol shared by the relay server and the browser client.
//
// Text frames carry JSON control messages. Binary frames carry encrypted
// payloads: the first 4 bytes are a peer id (big-endian uint32). A client
// writes the target's id there; the server rewrites it to the sender's id
// before forwarding. The server never sees plaintext: room ids are hashes of
// a key that lives only in the link fragment, and every payload is AES-GCM
// encrypted on the device.

/** Opaque room id: hex SHA-256 prefix of the room key. */
export const ROOM_ID = /^[0-9a-f]{32}$/
/** Short join code shown on a device that is already in the room. */
export const JOIN_CODE = /^[0-9]{6}$/

export const MAX_PEERS = 12
/** Upper bound for one binary frame (one encrypted chunk plus headers). */
export const MAX_FRAME = 128 * 1024
/** Upper bound for opaque strings (encrypted metadata, control messages). */
export const MAX_BLOB = 48 * 1024
export const CODE_TTL_MS = 120_000

export type ClientMsg =
  | { t: 'hello'; room: string; meta: string }
  | { t: 'msg'; to: number; data: string }
  | { t: 'code' }
  | { t: 'redeem'; code: string; name: string; pub: string }
  | { t: 'admit'; to: number; data: string }
  | { t: 'deny'; to: number }

export type ServerMsg =
  | { t: 'welcome'; id: number; peers: { id: number; meta: string }[] }
  | { t: 'join'; id: number; meta: string }
  | { t: 'leave'; id: number }
  | { t: 'msg'; from: number; data: string }
  | { t: 'code'; code: string; ttl: number }
  | { t: 'knock'; from: number; name: string; pub: string }
  | { t: 'admitted'; data: string }
  | { t: 'denied' }
  | { t: 'error'; reason: ErrorReason }

export type ErrorReason = 'bad-request' | 'room-full' | 'bad-code' | 'slow-down' | 'host-gone'
