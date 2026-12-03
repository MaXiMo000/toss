// App entry: wires the session (network, crypto, transfers) to the table UI.
import '@fontsource-variable/bricolage-grotesque/index.css'
import './styles.css'
import { Session } from './session.ts'
import { MAX_FILE, type Preview } from './transfer.ts'
import { isMuted, setMuted, unlock } from './ui/feel.ts'
import { Court } from './ui/court.ts'
import { ballIcon, closeIcon, plusIcon, soundOffIcon, soundOnIcon } from './ui/icons.ts'
import { Invite, KnockPrompt, NoteSheet } from './ui/invite.ts'
import { Stage, type HandItem } from './ui/stage.ts'
import { linkIn, thumbnail } from './ui/thumbs.ts'
import { toast } from './ui/toast.ts'
import { Viewer, type Received } from './ui/viewer.ts'

const $ = <T extends HTMLElement>(sel: string) => document.querySelector(sel) as T

function unsupported() {
  return !(window.crypto && crypto.subtle && window.WebSocket && window.Promise && window.TextEncoder && 'onpointerdown' in window)
}


/**
 * Weak devices get "lite": hard shadows instead of blurred ones. Decided from
 * hardware hints when the browser gives them, then from measured frame times.
 */
function tuneForDevice() {
  const goLite = () => document.documentElement.classList.add('lite')
  const nav = navigator as Navigator & { deviceMemory?: number }
  if ((nav.deviceMemory !== undefined && nav.deviceMemory <= 2) || (navigator.hardwareConcurrency || 8) <= 2) return goLite()
  const times: number[] = []
  let last = performance.now()
  const probe = (now: number) => {
    times.push(now - last)
    last = now
    if (times.length < 45) return void requestAnimationFrame(probe)
    times.sort((a, b) => a - b)
    if (times[times.length >> 1]! > 26) goLite()
  }
  requestAnimationFrame(probe)
}

/** Fine film grain for the desk, drawn once into a small tile. */
function grain() {
  const c = document.createElement('canvas')
  c.width = c.height = 160
  const g = c.getContext('2d')
  if (!g) return
  const img = g.createImageData(160, 160)
  for (let i = 0; i < img.data.length; i += 4) {
    const v = Math.random() * 255
    img.data[i] = img.data[i + 1] = img.data[i + 2] = v
    img.data[i + 3] = 13
  }
  g.putImageData(img, 0, 0)
  document.documentElement.style.setProperty('--grain', `url(${c.toDataURL('image/png')})`)
}

function start() {
  grain()
  tuneForDevice()

  $('.add-icon').innerHTML = plusIcon
  $('.invite .close').innerHTML = closeIcon
  const touch = matchMedia('(pointer: coarse)').matches

  const received: Received[] = []
  const names = new Map<string, { name: string; peer: string; preview?: Preview }>()
  let invite: Invite
  let knocks: KnockPrompt
  let aloneTimer: ReturnType<typeof setTimeout> | undefined
  let handCount = 0

  const session = new Session({
    peers(list) {
      stage.setPeers(list)
      clearTimeout(aloneTimer)
      // Wait out brief reconnects before putting the invite back in the middle of the table.
      if (!list.length) aloneTimer = setTimeout(() => { if (!session.list().length) invite.show(false) }, 1500)
      else if (invite.docked) invite.hide()
      court.peersChanged()
      updateHint()
    },
    online(on) {
      $('.status').hidden = on
      if (on) invite.refresh()
      else invite.offline()
    },
    code: (code, expiresAt) => invite.setCode(code, expiresAt),
    knock: (k) => knocks.add(k),
    joined: (r) => invite.joined(r),
    incoming(from, offer) {
      names.set(offer.tid, { name: offer.name, peer: from.name, preview: { thumb: offer.thumb, ratio: offer.ratio, note: offer.note } })
      stage.arrive(offer.tid, from, offer)
    },
    hand: (from, phase, atMe) => stage.peerHand(from, phase, atMe),
    game(from, e) {
      if (e.t === 'ball' && e.to === session.me.dev && !court.isOpen) toast(`${from.name} threw you the ball`)
      court.event(from, e)
    },
    progress: (tid, done, total) => stage.progress(tid, done, total),
    received(tid, file) {
      const n = names.get(tid)
      received.push({ tid, file, from: n?.peer ?? 'another device', preview: n?.preview })
      names.delete(tid)
      stage.received(tid)
    },
    sent(tid, ok, reason) {
      stage.sent(tid)
      const n = names.get(tid)
      names.delete(tid)
      if (!ok && n) toast(`${n.name} didn't reach ${n.peer}. ${reason ?? ''}`.trim(), 5000)
    },
    failed(tid, reason) {
      const n = names.get(tid)
      names.delete(tid)
      stage.failed(tid)
      if (n) toast(`${n.name} from ${n.peer} didn't arrive. ${reason}.`, 5000)
    },
  })

  const forget = (tid: string) => {
    const i = received.findIndex((r) => r.tid === tid)
    if (i >= 0) received.splice(i, 1)
  }

  const stage = new Stage($('.stage'), {
    thrown(peer, item, fling) {
      const tid = session.send(peer.id, item.file, fling, item.preview)
      names.set(tid, { name: item.file.name, peer: peer.name })
      return tid
    },
    forward(peer, tid, fling) {
      const r = received.find((x) => x.tid === tid)
      if (!r) return undefined
      const next = session.send(peer.id, r.file, fling, r.preview)
      names.set(next, { name: r.file.name, peer: peer.name })
      return next
    },
    discard: forget,
    open: (tid) => viewer.show(tid),
    noDevices: () => { invite.show(false); toast('Add a device first, then throw prints at it.') },
    changed(hand, table) {
      handCount = hand
      $('.clear-table').hidden = table === 0
      updateHint()
    },
    hand: (phase, at) => session.hand(phase, at),
  })

  const court = new Court($('.court'), session.me.dev, {
    send: (e) => session.game(e),
    targets: () => stage.targets(),
    ballWith: (dev, flash) => stage.ballWith(dev, flash),
    opened(open) {
      document.body.classList.toggle('playing', open)
      $('.play').setAttribute('aria-pressed', String(open))
      if (!open) stage.ballWith(undefined)
    },
  })
  $('.play').innerHTML = ballIcon
  $('.play').addEventListener('click', () => (court.isOpen ? court.close() : court.show()))

  invite = new Invite($('.invite'), session)
  knocks = new KnockPrompt($('.knock'), session)
  const viewer = new Viewer($('.viewer'), received, session.me.kind === 'phone' || session.me.kind === 'tablet', (tid) => {
    forget(tid)
    stage.remove(tid)
  })

  function updateHint() {
    const peers = session.list()
    const n = handCount
    const hint = $('.hint')
    const to = peers.length === 1 ? ` to ${peers[0]!.name}` : ''
    if (!n) hint.textContent = ''
    else if (!peers.length) hint.textContent = 'Add a device to send these'
    else if (touch) hint.textContent = `Throw it${to}, or hold it and swing your phone`
    else hint.textContent = `Throw it${to}, or drag it onto a device`
  }

  // ---- picking files ----

  const input = $<HTMLInputElement>('.file')
  const pick = () => input.click()
  $('.pick').addEventListener('click', pick)
  $('.more').addEventListener('click', pick)
  $('.clear').addEventListener('click', () => stage.clearHand())
  $('.clear-table').addEventListener('click', () => {
    stage.clearTable()
    received.length = 0
  })
  input.addEventListener('change', () => {
    void addFiles([...(input.files ?? [])])
    input.value = ''
  })

  // Thumbnails one at a time: decoding many large photos at once runs old phones out of memory.
  let queue = Promise.resolve()
  function addFiles(files: File[]) {
    const ok = files.filter((f) => f.size <= MAX_FILE)
    if (ok.length < files.length) toast('Files over 4 GB were left out.')
    for (const file of ok) {
      queue = queue.then(async () => {
        stage.addToHand([{ file, preview: await thumbnail(file) } as HandItem])
      })
    }
    return queue
  }

  // ---- notes and links ----

  const notes = new NoteSheet($('.note-sheet'), (text) => void addFiles([noteFile(text)]))
  $('.write').addEventListener('click', () => notes.show())

  // ---- files and text from outside the page ----

  const stageEl = $('.stage')
  const hasFiles = (e: DragEvent) => Array.prototype.indexOf.call(e.dataTransfer?.types ?? [], 'Files') >= 0
  addEventListener('dragover', (e) => {
    if (!hasFiles(e)) return
    e.preventDefault()
    stageEl.classList.add('dropping')
    stage.hover(stage.deviceAt(e.clientX, e.clientY))
  })
  addEventListener('dragleave', (e) => {
    if (e.relatedTarget) return
    stageEl.classList.remove('dropping')
    stage.hover(undefined)
  })
  addEventListener('drop', (e) => {
    stageEl.classList.remove('dropping')
    stage.hover(undefined)
    if (!e.dataTransfer?.files.length) return
    e.preventDefault()
    // Dropped straight onto a device: send right away.
    const target = stage.deviceAt(e.clientX, e.clientY)
    void addFiles([...e.dataTransfer.files]).then(() => { if (target) stage.sendHandTo(target) })
  })
  addEventListener('paste', (e) => {
    if ((e.target as HTMLElement).closest('input, textarea')) return
    const files = [...(e.clipboardData?.files ?? [])]
    const text = e.clipboardData?.getData('text/plain')?.trim()
    if (files.length) void addFiles(files)
    else if (text) void addFiles([noteFile(text)])
  })

  // ---- this device ----

  const nameIn = $<HTMLInputElement>('.me-name')
  nameIn.value = session.me.name
  const commit = () => {
    session.rename(nameIn.value)
    nameIn.value = session.me.name
    updateHint()
  }
  nameIn.addEventListener('change', commit)
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameIn.blur() })

  const soundBtn = $<HTMLButtonElement>('.sound')
  const showSound = () => {
    soundBtn.innerHTML = isMuted() ? soundOffIcon : soundOnIcon
    soundBtn.setAttribute('aria-label', isMuted() ? 'Turn sounds on' : 'Turn sounds off')
    soundBtn.setAttribute('aria-pressed', String(!isMuted()))
  }
  soundBtn.addEventListener('click', () => { setMuted(!isMuted()); unlock(); showSound() })
  showSound()

  $('.add').addEventListener('click', () => invite.show(session.list().length > 0))

  void session.start().then(() => {
    if (!session.list().length) invite.show(false)
  })

  // ---- Android share menu: install the app, then pick up whatever was shared to it ----

  if ('serviceWorker' in navigator) navigator.serviceWorker.register('/sw.js').catch(() => {})
  void takeShared()
  let installEvent: (Event & { prompt(): Promise<void> }) | undefined
  const installBtn = $<HTMLButtonElement>('.install')
  addEventListener('beforeinstallprompt', (e) => {
    e.preventDefault()
    installEvent = e as typeof installEvent
    installBtn.hidden = false
  })
  addEventListener('appinstalled', () => {
    installBtn.hidden = true
    toast('Toss is in your share menu now')
  })
  installBtn.addEventListener('click', () => {
    installBtn.hidden = true
    void installEvent?.prompt()
  })

  /** Files the service worker kept from a share become prints in the hand. */
  async function takeShared() {
    if (!new URLSearchParams(location.search).has('shared') || !('caches' in window)) return
    history.replaceState(null, '', location.pathname + location.hash)
    const cache = await caches.open('toss-share')
    const files: File[] = []
    for (const req of await cache.keys()) {
      const res = await cache.match(req)
      if (!res) continue
      if (new URL(req.url).pathname === '/share/text') {
        const text = (await res.text()).trim()
        if (text) files.push(noteFile(text))
        continue
      }
      const blob = await res.blob()
      let name = 'file'
      try { name = decodeURIComponent(res.headers.get('X-Name') ?? 'file') } catch { /* keep the default */ }
      files.push(new File([blob], name, { type: blob.type }))
    }
    await caches.delete('toss-share')
    if (!files.length) return
    await addFiles(files)
    toast(files.length === 1 ? 'Ready to throw' : `${files.length} ready to throw`)
  }
}

/** Text becomes a small .txt file named after its first words. */
function noteFile(text: string) {
  const link = linkIn(text)
  // A bare link is named after its site; anything else after its first line.
  const first = (link && text.trim() === link ? /^https?:\/\/([^/?#]+)/i.exec(link)![1]! : text.split('\n')[0]!).replace(/[^\w .-]+/g, ' ').trim().slice(0, 32) || 'Note'
  return new File([text], `${first}.txt`, { type: 'text/plain' })
}

if (unsupported()) {
  document.body.innerHTML = `<p class="noscript">${window.isSecureContext === false
    ? 'Toss needs a secure (https) address. Open it through its https link.'
    : 'This browser is too old for Toss. Update it, or open Toss in Chrome, Safari, Firefox or Edge.'}</p>`
} else {
  start()
}
