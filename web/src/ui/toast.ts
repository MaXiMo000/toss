// One short message at a time, announced to screen readers.
let el: HTMLElement
let timer: ReturnType<typeof setTimeout>

export function toast(text: string, ms = 3200) {
  if (!el) {
    el = document.createElement('div')
    el.className = 'toast'
    el.setAttribute('role', 'status')
    el.setAttribute('aria-live', 'polite')
    document.body.appendChild(el)
  }
  el.textContent = text
  el.classList.add('show')
  clearTimeout(timer)
  timer = setTimeout(() => el.classList.remove('show'), ms)
}
