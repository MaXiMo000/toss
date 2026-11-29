// The invite print (QR code and short code, or a field for entering a code)
// and the prompt that lets a device in when someone uses your code.
import type { Knock, Session } from '../session.ts'
import { qrSvg } from './qr.ts'
import { toast } from './toast.ts'

const $ = <T extends HTMLElement>(root: ParentNode, sel: string) => root.querySelector(sel) as T

export class Invite {
  private readonly el: HTMLElement
  private readonly session: Session
  private codeTimer?: ReturnType<typeof setTimeout>
  private link = ''
  private expires = 0
  private open = false
  private floating = false
  private lastFocus?: Element | null

  constructor(el: HTMLElement, session: Session) {
    this.el = el
    this.session = session
    $(el, '.host').textContent = location.host
    $(el, '.copy').addEventListener('click', () => void this.copy())
    $(el, '.enter').addEventListener('click', () => this.flip(true))
    $(el, '.back').addEventListener('click', () => this.flip(false))
    $(el, '.close').addEventListener('click', () => this.hide())
    $(el, '.reset').addEventListener('click', () => {
      if (!confirm('Disconnect this device from the others? You can add it again later.')) return
      void session.startOver().then(() => { this.refresh(); this.hide(); toast('This device is on its own now') })
    })
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape' && this.floating) this.hide() })
    el.addEventListener('click', (e) => { if (e.target === el && this.floating) this.hide() })

    const input = $<HTMLInputElement>(el, 'input')
    const form = $<HTMLFormElement>(el, 'form')
    input.addEventListener('input', () => {
      const digits = input.value.replace(/\D/g, '').slice(0, 6)
      input.value = digits.length > 3 ? `${digits.slice(0, 3)} ${digits.slice(3)}` : digits
      this.error('')
      if (digits.length === 6) form.requestSubmit ? form.requestSubmit() : form.dispatchEvent(new Event('submit', { cancelable: true }))
    })
    form.addEventListener('submit', (e) => {
      e.preventDefault()
      const code = input.value.replace(/\D/g, '')
      if (code.length !== 6) return this.error('The code has 6 digits.')
      this.busy(true)
      void session.redeem(code)
    })
  }

  /** Docked: the centrepiece while this device is alone. Floating: opened from the + button. */
  show(floating: boolean) {
    this.floating = floating
    this.el.classList.toggle('floating', floating)
    if (!this.open) {
      this.open = true
      this.lastFocus = document.activeElement
      this.el.hidden = false
      void this.el.offsetWidth
      this.el.classList.add('open')
    }
    this.refresh()
    if (floating) $(this.el, '.close').focus()
  }

  hide() {
    if (!this.open) return
    this.open = false
    this.el.classList.remove('open')
    this.flip(false)
    clearTimeout(this.codeTimer)
    setTimeout(() => { if (!this.open) this.el.hidden = true }, 320)
    if (this.floating && this.lastFocus instanceof HTMLElement) this.lastFocus.focus()
  }

  /** Open in the middle of the table (not as an overlay). */
  get docked() { return this.open && !this.floating }

  /** Redraw the QR and fetch a code if the current one is missing or stale. */
  refresh() {
    if (!this.session.room) return
    const link = this.session.inviteLink()
    if (link !== this.link) {
      this.link = link
      $(this.el, '.qr').innerHTML = qrSvg(link)
      this.expires = 0
    }
    if (this.open && Date.now() > this.expires - 5000) {
      $(this.el, '.code').textContent = '··· ···'
      this.session.requestCode()
    }
  }

  setCode(code: string, expiresAt: number) {
    this.expires = expiresAt
    $(this.el, '.code').textContent = `${code.slice(0, 3)} ${code.slice(3)}`
    clearTimeout(this.codeTimer)
    this.codeTimer = setTimeout(() => this.refresh(), Math.max(1000, expiresAt - Date.now() - 4000))
  }

  /** The server forgets codes when the connection drops. */
  offline() { this.expires = 0 }

  joined(result: 'ok' | 'denied' | 'bad-code' | 'slow-down' | 'gone') {
    this.busy(false)
    if (result === 'ok') {
      $<HTMLInputElement>(this.el, 'input').value = ''
      this.link = ''
      this.hide()
      toast('Connected. Your devices are along the top.')
      return
    }
    this.error({
      denied: 'The other device said no.',
      'bad-code': "That code didn't work. Check it, or ask for a new one.",
      'slow-down': 'Too many tries. Wait a minute, then try again.',
      gone: 'The other device went offline. Ask for a new code.',
    }[result])
  }

  private flip(toEnter: boolean) {
    this.el.classList.toggle('flipped', toEnter)
    this.error('')
    if (toEnter) setTimeout(() => $<HTMLInputElement>(this.el, 'input').focus(), 260)
  }

  private busy(on: boolean) {
    $<HTMLButtonElement>(this.el, 'form button[type=submit]').disabled = on
    $(this.el, 'form button[type=submit]').textContent = on ? 'Waiting for approval…' : 'Join'
  }

  private error(text: string) { $(this.el, '.err').textContent = text }

  private async copy() {
    try {
      await navigator.clipboard.writeText(this.link)
    } catch {
      // Older browsers: copy through a temporary field.
      const t = document.createElement('textarea')
      t.value = this.link
      t.setAttribute('readonly', '')
      t.style.position = 'fixed'
      t.style.opacity = '0'
      document.body.appendChild(t)
      t.select()
      document.execCommand('copy')
      t.remove()
    }
    toast('Link copied. Anyone with it can join, so share it only with your own devices.')
  }
}

/** Asks before letting a device in through a code; one request at a time. */
export class KnockPrompt {
  private readonly el: HTMLElement
  private readonly session: Session
  private queue: Knock[] = []

  constructor(el: HTMLElement, session: Session) {
    this.el = el
    this.session = session
    $(el, '.allow').addEventListener('click', () => this.answer(true))
    $(el, '.deny').addEventListener('click', () => this.answer(false))
  }

  add(k: Knock) {
    this.queue.push(k)
    if (this.queue.length === 1) this.render()
  }

  private render() {
    const k = this.queue[0]
    if (!k) {
      this.el.classList.remove('open')
      setTimeout(() => { if (!this.queue.length) this.el.hidden = true }, 300)
      return
    }
    $(this.el, '.who').textContent = k.name
    this.el.hidden = false
    void this.el.offsetWidth
    this.el.classList.add('open')
    $(this.el, '.allow').focus()
  }

  private answer(allow: boolean) {
    const k = this.queue.shift()
    if (k) void this.session.answer(k, allow)
    this.render()
  }
}

/** A sheet of paper to write a note or paste a link, which becomes a print in your hand. */
export class NoteSheet {
  private readonly el: HTMLElement
  private readonly text: HTMLTextAreaElement
  private lastFocus?: Element | null

  constructor(el: HTMLElement, onAdd: (text: string) => void) {
    this.el = el
    this.text = $<HTMLTextAreaElement>(el, 'textarea')
    $(el, 'form').addEventListener('submit', (e) => {
      e.preventDefault()
      const v = this.text.value.trim()
      if (!v) return this.text.focus()
      onAdd(v)
      this.text.value = ''
      this.hide()
    })
    $(el, '.cancel').addEventListener('click', () => this.hide())
    el.addEventListener('keydown', (e) => { if (e.key === 'Escape') this.hide() })
    el.addEventListener('click', (e) => { if (e.target === el) this.hide() })
  }

  show() {
    this.lastFocus = document.activeElement
    this.el.hidden = false
    void this.el.offsetWidth
    this.el.classList.add('open')
    setTimeout(() => this.text.focus(), 120)
  }

  hide() {
    this.el.classList.remove('open')
    setTimeout(() => { if (!this.el.classList.contains('open')) this.el.hidden = true }, 300)
    if (this.lastFocus instanceof HTMLElement) this.lastFocus.focus()
  }
}
