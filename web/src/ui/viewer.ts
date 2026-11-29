// Full-screen look at a received file, with saving that suits the device:
// the share sheet on phones (so photos can go straight to the gallery),
// a normal download elsewhere.
import { closeIcon, leftIcon, rightIcon } from './icons.ts'
import type { Preview } from '../transfer.ts'
import { extOf, isNote, linkIn, sizeText } from './thumbs.ts'
import { toast } from './toast.ts'

export interface Received { tid: string; file: File; from: string; preview?: Preview }

const $ = <T extends HTMLElement>(root: ParentNode, sel: string) => root.querySelector(sel) as T

export class Viewer {
  private readonly el: HTMLElement
  private readonly list: Received[]
  private readonly mobile: boolean
  private index = 0
  private url = ''
  private lastFocus?: Element | null
  private readonly onRemove: (tid: string) => void

  constructor(el: HTMLElement, list: Received[], mobile: boolean, onRemove: (tid: string) => void) {
    this.el = el
    this.list = list
    this.mobile = mobile
    this.onRemove = onRemove
    $(el, '.prev').innerHTML = leftIcon
    $(el, '.next').innerHTML = rightIcon
    $(el, '.close').innerHTML = closeIcon
    $(el, '.prev').addEventListener('click', () => this.go(-1))
    $(el, '.next').addEventListener('click', () => this.go(1))
    $(el, '.close').addEventListener('click', () => this.hide())
    $(el, '.save').addEventListener('click', () => void this.save([this.list[this.index]!.file]))
    $(el, '.save-all').addEventListener('click', () => void this.save(this.list.map((r) => r.file)))
    $(el, '.remove').addEventListener('click', () => this.remove())
    $(el, '.copy').addEventListener('click', () => void this.copy())
    el.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') this.hide()
      else if (e.key === 'ArrowLeft') this.go(-1)
      else if (e.key === 'ArrowRight') this.go(1)
      else if (e.key === 'Tab') this.trap(e)
    })
  }

  show(tid: string) {
    const i = this.list.findIndex((r) => r.tid === tid)
    if (i < 0) return
    this.lastFocus = document.activeElement
    this.index = i
    this.el.hidden = false
    void this.el.offsetWidth
    this.el.classList.add('open')
    this.render()
    $(this.el, '.close').focus()
  }

  hide() {
    this.el.classList.remove('open')
    setTimeout(() => {
      if (this.el.classList.contains('open')) return
      this.el.hidden = true
      this.release()
    }, 260)
    if (this.lastFocus instanceof HTMLElement) this.lastFocus.focus()
  }

  private go(step: number) {
    const n = this.list.length
    if (n < 2) return
    this.index = (this.index + step + n) % n
    this.render()
  }

  private release() {
    $(this.el, '.media').innerHTML = ''
    if (this.url) URL.revokeObjectURL(this.url)
    this.url = ''
  }

  private render() {
    this.release()
    const { file, from } = this.list[this.index]!
    const media = $(this.el, '.media')
    this.url = URL.createObjectURL(file)
    const type = file.type
    let node: HTMLElement
    if (isNote(file)) {
      const paper = document.createElement('div')
      paper.className = 'note-view'
      paper.textContent = '…'
      void new Response(file).text().then((t) => {
        paper.textContent = t
        const link = linkIn(t)
        const open = $<HTMLAnchorElement>(this.el, '.open-link')
        open.hidden = !link
        if (link) open.href = link
      })
      node = paper
    } else if (type.startsWith('image/')) {
      const img = document.createElement('img')
      img.src = this.url
      img.alt = file.name
      node = img
    } else if (type.startsWith('video/') || type.startsWith('audio/')) {
      const m = document.createElement(type.startsWith('video/') ? 'video' : 'audio')
      m.src = this.url
      m.controls = true
      m.setAttribute('playsinline', '')
      node = m
    } else {
      node = document.createElement('div')
      node.className = 'glyph big'
      node.textContent = extOf(file.name)
    }
    media.appendChild(node)
    $(this.el, '.name').textContent = file.name
    $(this.el, '.size').textContent = `${sizeText(file.size)}, from ${from}`
    $(this.el, '.copy').hidden = !isNote(file)
    $(this.el, '.open-link').hidden = true
    const many = this.list.length > 1
    $(this.el, '.prev').hidden = $(this.el, '.next').hidden = !many
    $(this.el, '.save-all').hidden = !many
    $(this.el, '.save-all').textContent = `Save all ${this.list.length}`
  }

  /** Takes the open file off the table and shows the next one, or closes when none are left. */
  private remove() {
    const r = this.list[this.index]
    if (!r) return
    this.onRemove(r.tid)
    if (!this.list.length) return this.hide()
    this.index = Math.min(this.index, this.list.length - 1)
    this.render()
  }

  private async copy() {
    const text = await new Response(this.list[this.index]!.file).text()
    try {
      await navigator.clipboard.writeText(text)
      toast('Copied')
    } catch {
      toast('Copying is blocked here. Select the text and copy it instead.')
    }
  }

  private async save(files: File[]) {
    const nav = navigator as Navigator & { canShare?: (d: ShareData) => boolean }
    if (this.mobile && nav.canShare && nav.canShare({ files })) {
      try {
        await nav.share({ files })
        return
      } catch (e) {
        if ((e as Error).name === 'AbortError') return
      }
    }
    files.forEach((f, i) => setTimeout(() => download(f), i * 250))
    if (files.length > 1) toast(`Saving ${files.length} files to Downloads`)
  }

  private trap(e: KeyboardEvent) {
    const items = [...this.el.querySelectorAll<HTMLElement>('button:not([hidden]), a:not([hidden]), video, audio')]
    if (!items.length) return
    const first = items[0]!
    const last = items[items.length - 1]!
    if (e.shiftKey && document.activeElement === first) { e.preventDefault(); last.focus() }
    else if (!e.shiftKey && document.activeElement === last) { e.preventDefault(); first.focus() }
  }
}

function download(file: File) {
  const a = document.createElement('a')
  a.href = URL.createObjectURL(file)
  a.download = file.name
  a.rel = 'noopener'
  document.body.appendChild(a)
  a.click()
  a.remove()
  setTimeout(() => URL.revokeObjectURL(a.href), 60_000)
}
