// Line icons for device kinds and a few actions, drawn on a 24px grid.
import type { Kind } from '../device.ts'

const svg = (body: string) => `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`

export const deviceIcon: Record<Kind, string> = {
  phone: svg('<rect x="7" y="2.5" width="10" height="19" rx="2.4"/><path d="M10.5 18.5h3"/>'),
  tablet: svg('<rect x="4.5" y="2.5" width="15" height="19" rx="2.2"/><path d="M11 18.5h2"/>'),
  laptop: svg('<rect x="5" y="5" width="14" height="10" rx="1.4"/><path d="M2.5 18.5h19"/>'),
  desktop: svg('<rect x="3" y="4" width="18" height="12" rx="1.6"/><path d="M9 20h6M12 16v4"/>'),
}

export const plusIcon = svg('<path d="M12 5v14M5 12h14"/>')
export const closeIcon = svg('<path d="M6 6l12 12M18 6L6 18"/>')
export const leftIcon = svg('<path d="M15 5l-7 7 7 7"/>')
export const rightIcon = svg('<path d="M9 5l7 7-7 7"/>')
export const soundOnIcon = svg('<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M15.5 9a4 4 0 0 1 0 6M18 6.5a7.5 7.5 0 0 1 0 11"/>')
export const soundOffIcon = svg('<path d="M4 9.5h3.5L12 5.5v13l-4.5-4H4z"/><path d="M16 9.5l5 5M21 9.5l-5 5"/>')
export const ballIcon = svg('<circle cx="12" cy="12" r="8"/><path d="M6.5 8.5c3 1 5 4 5.5 11M9 4.5c2.5 2.5 6 3.5 10.5 2.5M5 14c4-1 9 0 14.5 3"/>')
