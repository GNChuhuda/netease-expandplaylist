const shapes = {
  albums:
    '<path d="M6 4h12M9 1h6"/><rect x="3" y="7" width="18" height="15" rx="3"/><path d="M14 16v-5l3 1"/><ellipse cx="12" cy="17" rx="2" ry="1.5"/>',
  history: '<path d="M3 11a9 9 0 1 1 2 7M3 5v6h5m4-4v5l3 2"/>',
  help: '<circle cx="12" cy="12" r="9.5"/><path d="M9.2 9a2.9 2.9 0 0 1 5.8 0c0 2.2-3 2.1-3 4.5m0 3v.15"/>',
  qr: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h2v2h-2zm7 0v2m-7 5h2m3-3v3h2"/><path d="M6.5 6.5h.1m11 0h.1m-11.2 11h.1"/>',
  refresh:
    '<path d="M21 11a9 9 0 0 0-16-5l-2 3m0-6v6h6m-6 4a9 9 0 0 0 16 5l2-3m0 6v-6h-6"/>',
  search: '<circle cx="10.5" cy="10.5" r="7.5"/><path d="m16 16 5 5"/>',
  grid: '<rect x="3" y="3" width="7" height="7" rx="1.5"/><rect x="14" y="3" width="7" height="7" rx="1.5"/><rect x="3" y="14" width="7" height="7" rx="1.5"/><rect x="14" y="14" width="7" height="7" rx="1.5"/>',
  list: '<path d="M8 5h13M8 12h13M8 19h13M3 5h.6M3 12h.6M3 19h.6"/>',
  sliders:
    '<path d="M3 6h3m5 0h10M3 18h10m5 0h3M3 12h9m5 0h4"/><circle cx="8.5" cy="6" r="2.25"/><circle cx="14.5" cy="12" r="2.25"/><circle cx="15.5" cy="18" r="2.25"/>',
  lock: '<rect x="4.5" y="10" width="15" height="11" rx="2"/><path d="M7 10V7a5 5 0 0 1 10 0v3m-5 5v2"/>',
  globe:
    '<circle cx="12" cy="12" r="9.5"/><ellipse cx="12" cy="12" rx="4.4" ry="9.5"/><path d="M3 12h18"/>',
  merge: '<path d="M5 20v-2a7 7 0 0 1 7-7V3m7 17v-2a7 7 0 0 0-7-7m-4-4 4-4 4 4"/>',
  report: '<path d="M3 3v17h18M8 15v-4m5 4V5m5 10V8"/>',
  restore: '<path d="M12 16V3m-5 5 5-5 5 5M4 15v4a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2v-4"/>',
  sparkles:
    '<path d="M10 4c1.2 6.8 2.2 7.8 9 9-6.8 1.2-7.8 2.2-9 9-1.2-6.8-2.2-7.8-9-9 6.8-1.2 7.8-2.2 9-9Zm9-3v7m-3.5-3.5h7M20 17v4m-2-2h4"/>',
  shield: '<path d="m12 2 8 3v6q0 7-8 11-8-4-8-11V5zM8.5 12l2.3 2.3L16 9"/>',
  down: '<path d="m6 9 6 6 6-6"/>',
  trash: '<path d="M3 6h18m-12 0V3h6v3m-9 1 1 14h10l1-14m-8 4v6m4-6v6"/>',
  x: '<path d="m6 6 12 12M6 18 18 6"/>',
  check: '<path d="m5 12 4.5 4.5L19 7" stroke-width="2.6"/>',
  disc: '<circle cx="12" cy="12" r="9.5"/><circle cx="12" cy="12" r="2.5"/><path d="M6 11a6 6 0 0 1 5-5m2 12a6 6 0 0 0 5-5"/>',
  download: '<path d="M4 16v4h16v-4M12 3v12m-5-5 5 5 5-5"/>',
  external: '<path d="M11 5H4v15h15v-7M13 3h8v8m0-8L10 14"/>',
  alert: '<circle cx="12" cy="12" r="9.5"/><path d="M12 7v6m0 3.5v.1"/>',
}
export function icon(name) {
  return `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.85" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${shapes[name]}</svg>`
}
