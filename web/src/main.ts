// App entry: wires the session (network, crypto, transfers) to the table UI.
import '@fontsource-variable/bricolage-grotesque/index.css'
import './styles.css'
import { Session } from './session.ts'
import { MAX_FILE } from './transfer.ts'
import { closeIcon, plusIcon } from './ui/icons.ts'
import { Invite, KnockPrompt } from './ui/invite.ts'
import { Stage, type HandItem } from './ui/stage.ts'
import { thumbnail } from './ui/thumbs.ts'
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

  const received: Received[] = []
  const names = new Map<string, { name: string; peer: string }>()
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
      names.set(offer.tid, { name: offer.name, peer: from.name })
      stage.arrive(offer.tid, from, offer)
    },
    progress: (tid, done, total) => stage.progress(tid, done, total),
    received(tid, file) {
      received.push({ tid, file, from: names.get(tid)?.peer ?? 'another device' })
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

  const stage = new Stage($('.stage'), {
    thrown(peer, item, fling) {
      const tid = session.send(peer.id, item.file, fling, item.preview)
      names.set(tid, { name: item.file.name, peer: peer.name })
      return tid
    },
    open: (tid) => viewer.show(tid),
    noDevices: () => { invite.show(false); toast('Add a device first, then flick prints toward it.') },
    handChanged: (n) => { handCount = n; updateHint() },
  })

  invite = new Invite($('.invite'), session)
  knocks = new KnockPrompt($('.knock'), session)
  const viewer = new Viewer($('.viewer'), received, session.me.kind === 'phone' || session.me.kind === 'tablet')

  function updateHint() {
    const peers = session.list()
    const n = handCount
    const hint = $('.hint')
    if (!n) hint.textContent = ''
    else if (!peers.length) hint.textContent = 'Add a device to send these'
    else if (peers.length === 1) hint.textContent = `Flick up to send to ${peers[0]!.name}, or tap it to send ${n > 1 ? `all ${n}` : 'this'}`
    else hint.textContent = `Flick toward a device, or tap one to send ${n > 1 ? `all ${n}` : 'this'}`
  }

  // ---- picking files ----

  const input = $<HTMLInputElement>('.file')
  const pick = () => input.click()
  $('.pick').addEventListener('click', pick)
  $('.more').addEventListener('click', pick)
  $('.clear').addEventListener('click', () => stage.clearHand())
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

  const stageEl = $('.stage')
  addEventListener('dragover', (e) => {
    if (Array.prototype.indexOf.call(e.dataTransfer?.types ?? [], 'Files') < 0) return
    e.preventDefault()
    stageEl.classList.add('dropping')
  })
  addEventListener('dragleave', (e) => { if (!e.relatedTarget) stageEl.classList.remove('dropping') })
  addEventListener('drop', (e) => {
    stageEl.classList.remove('dropping')
    if (!e.dataTransfer?.files.length) return
    e.preventDefault()
    void addFiles([...e.dataTransfer.files])
  })
  addEventListener('paste', (e) => {
    if ((e.target as HTMLElement).closest('input, textarea')) return
    const files = [...(e.clipboardData?.files ?? [])]
    if (files.length) void addFiles(files)
  })

  // ---- this device's name ----

  const nameIn = $<HTMLInputElement>('.me-name')
  nameIn.value = session.me.name
  const commit = () => {
    session.rename(nameIn.value)
    nameIn.value = session.me.name
    updateHint()
  }
  nameIn.addEventListener('change', commit)
  nameIn.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameIn.blur() })

  $('.add').addEventListener('click', () => invite.show(session.list().length > 0))

  void session.start().then(() => {
    if (!session.list().length) invite.show(false)
  })
}

if (unsupported()) {
  document.body.innerHTML = `<p class="noscript">${window.isSecureContext === false
    ? 'Toss needs a secure (https) address. Open it through its https link.'
    : 'This browser is too old for Toss. Update it, or open Toss in Chrome, Safari, Firefox or Edge.'}</p>`
} else {
  start()
}
