// Small JPEG previews: sent with the offer so the card shows the real
// picture, at its real shape, while the bytes are still in the air.
import { NOTE_PREVIEW, type Preview } from '../transfer.ts'

const MAX = 420

function draw(src: CanvasImageSource, w: number, h: number): Preview | undefined {
  if (!w || !h) return undefined
  const scale = Math.min(1, MAX / Math.max(w, h))
  const canvas = document.createElement('canvas')
  canvas.width = Math.round(w * scale)
  canvas.height = Math.round(h * scale)
  const ctx = canvas.getContext('2d')
  if (!ctx) return undefined
  ctx.drawImage(src, 0, 0, canvas.width, canvas.height)
  let thumb = canvas.toDataURL('image/jpeg', 0.75)
  if (thumb.length >= 60_000) thumb = canvas.toDataURL('image/jpeg', 0.45)
  return { thumb, ratio: Math.min(5, Math.max(0.2, h / w)) }
}

function withTimeout<T>(p: Promise<T>, ms: number) {
  return Promise.race([p, new Promise<undefined>((r) => setTimeout(() => r(undefined), ms))])
}

export function thumbnail(file: File): Promise<Preview | undefined> {
  // Short text files travel with their words visible on the card.
  if (isNote(file)) return new Response(file).text().then((t) => ({ note: t.slice(0, NOTE_PREVIEW) }), () => undefined)
  const url = URL.createObjectURL(file)
  const done = (v: Preview | undefined) => { URL.revokeObjectURL(url); return v }
  if (file.type.startsWith('image/')) {
    return withTimeout(new Promise<Preview | undefined>((resolve) => {
      const img = new Image()
      img.onload = () => resolve(draw(img, img.naturalWidth, img.naturalHeight))
      img.onerror = () => resolve(undefined)
      img.src = url
    }), 6000).then(done, () => done(undefined))
  }
  if (file.type.startsWith('video/')) {
    return withTimeout(new Promise<Preview | undefined>((resolve) => {
      const v = document.createElement('video')
      v.muted = true
      v.playsInline = true
      v.preload = 'auto'
      v.onloadeddata = () => { v.currentTime = Math.min(0.5, (v.duration || 1) / 3) }
      v.onseeked = () => resolve(draw(v, v.videoWidth, v.videoHeight))
      v.onerror = () => resolve(undefined)
      v.src = url
    }), 4000).then(done, () => done(undefined))
  }
  return Promise.resolve(done(undefined))
}

/** "PDF", "MP4"… for cards without a picture. */
export const extOf = (name: string) => (/\.([a-z0-9]{1,5})$/i.exec(name)?.[1] ?? 'file').toUpperCase()

export function sizeText(n: number) {
  if (n < 1024) return `${n} B`
  if (n < 1024 ** 2) return `${Math.round(n / 1024)} KB`
  if (n < 1024 ** 3) return `${(n / 1024 ** 2).toFixed(n < 10 * 1024 ** 2 ? 1 : 0)} MB`
  return `${(n / 1024 ** 3).toFixed(1)} GB`
}

/** Plain text small enough to read on a card: notes, copied links, .txt and .md files. */
export const isNote = (f: { type: string; name: string; size: number }) =>
  f.size <= 256 * 1024 && (f.type.startsWith('text/plain') || /\.(txt|md)$/i.test(f.name))

/** The first web address in a piece of text, if any. */
export const linkIn = (text: string) => /https?:\/\/[^\s<>"']+/i.exec(text)?.[0]
