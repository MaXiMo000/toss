// Renders a link as an inline SVG QR code. Square modules scan best on old phone cameras.
import qrcode from 'qrcode-generator'

export function qrSvg(text: string): string {
  const qr = qrcode(0, 'M')
  qr.addData(text)
  qr.make()
  const n = qr.getModuleCount()
  let d = ''
  for (let r = 0; r < n; r++) for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c},${r}h1v1h-1z`
  // A 2-module quiet zone is enough for phone cameras on a white card.
  return `<svg viewBox="-2 -2 ${n + 4} ${n + 4}" role="img" aria-label="QR code that opens the invite link"><path d="${d}" fill="currentColor" shape-rendering="crispEdges"/></svg>`
}
