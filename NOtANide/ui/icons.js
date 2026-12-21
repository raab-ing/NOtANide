// icons.js — inline SVG icon set replacing the emoji/glyph mash. One
// helper: `I(name, cls)` → svg string, inherits currentColor via stroke.
// 24×24 viewBox, 1.8 stroke, round caps — lucide-adjacent geometry.
"use strict";

const I = (name, cls = "") => {
  const d = I._d[name];
  return `<svg class="ic ${cls}" viewBox="0 0 24 24" fill="none" stroke="currentColor"
    stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${d || ""}</svg>`;
};

I._d = {
  // ---- chrome / navigation ----
  menu:     `<path d="M4 6h16M4 12h16M4 18h16"/>`,
  search:   `<circle cx="11" cy="11" r="7"/><path d="m20 20-3.5-3.5"/>`,
  gear:     `<circle cx="12" cy="12" r="3.2"/><path d="M12 2.8v2.6M12 18.6v2.6M4.5 7.5l2.2 1.3M17.3 15.2l2.2 1.3M4.5 16.5l2.2-1.3M17.3 8.8l2.2-1.3M2.8 12h2.6M18.6 12h2.6"/>`,
  x:        `<path d="M6 6l12 12M18 6 6 18"/>`,
  check:    `<path d="m5 12.5 4.5 4.5L19 7.5"/>`,
  chevD:    `<path d="m6 9 6 6 6-6"/>`,
  chevU:    `<path d="m6 15 6-6 6 6"/>`,
  chevR:    `<path d="m9 6 6 6-6 6"/>`,
  chevL:    `<path d="m15 6-6 6 6 6"/>`,
  arrowL:   `<path d="M19 12H5m6-6-6 6 6 6"/>`,
  arrowR:   `<path d="M5 12h14m-6-6 6 6-6 6"/>`,
  arrowU:   `<path d="M12 19V5m-6 6 6-6 6 6"/>`,
  arrowD:   `<path d="M12 5v14m-6-6 6 6 6-6"/>`,
  dotsV:    `<circle cx="12" cy="5" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="19" r="1.4" fill="currentColor" stroke="none"/>`,
  dotsH:    `<circle cx="5" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="1.4" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="1.4" fill="currentColor" stroke="none"/>`,
  plus:     `<path d="M12 5v14M5 12h14"/>`,
  minus:    `<path d="M5 12h14"/>`,

  // ---- agents / sessions ----
  server:   `<rect x="3" y="4" width="18" height="7" rx="1.6"/><rect x="3" y="13" width="18" height="7" rx="1.6"/><path d="M7 7.5h.01M7 16.5h.01M11 7.5h.01M11 16.5h.01"/>`,
  wsl:      `<rect x="3" y="3" width="8" height="8" rx="1.2"/><rect x="13" y="3" width="8" height="8" rx="1.2"/><rect x="3" y="13" width="8" height="8" rx="1.2"/><rect x="13" y="13" width="8" height="8" rx="1.2"/>`,
  folder:   `<path d="M3.5 6.5a1.5 1.5 0 0 1 1.5-1.5h4l2 2.5h8a1.5 1.5 0 0 1 1.5 1.5v8a1.5 1.5 0 0 1-1.5 1.5H5a1.5 1.5 0 0 1-1.5-1.5z"/>`,
  archive:  `<rect x="3.5" y="4.5" width="17" height="4.5" rx="1"/><path d="M5 9v9a1.5 1.5 0 0 0 1.5 1.5h11A1.5 1.5 0 0 0 19 18V9M10 13h4"/>`,
  pane:     `<rect x="3" y="4.5" width="18" height="15" rx="1.5"/><path d="M13 4.5v15"/>`,
  panes:    `<rect x="3" y="4.5" width="18" height="15" rx="1.5"/><path d="M12 4.5v15M12 12h9"/>`,
  home:     `<path d="m4 11 8-7 8 7v8.5a1.5 1.5 0 0 1-1.5 1.5h-13A1.5 1.5 0 0 1 4 19.5z"/><path d="M9.5 20.5v-6h5v6"/>`,
  pin:      `<path d="m9 4 6-1 2 6 3.5 3.5-3 1.5L15 20l-6-3-4.5 1.5 3-6L5 7z" transform="rotate(15 12 12) scale(.8) translate(3 3)"/>`,
  clock:    `<circle cx="12" cy="12" r="8.5"/><path d="M12 7.5V12l3 2"/>`,
  tag:      `<path d="m12.6 3.5 7 7a1.5 1.5 0 0 1 0 2.1l-7 7a1.5 1.5 0 0 1-2.1 0l-7-7V3.5z"/><circle cx="8.5" cy="8.5" r="1.4" fill="currentColor" stroke="none"/>`,
  link:     `<path d="M10 14a4.5 4.5 0 0 0 6.4.4l3-3a4.5 4.5 0 0 0-6.4-6.4l-1.7 1.7"/><path d="M14 10a4.5 4.5 0 0 0-6.4-.4l-3 3a4.5 4.5 0 0 0 6.4 6.4l1.7-1.7"/>`,
  share:    `<circle cx="6" cy="12" r="2.5"/><circle cx="17.5" cy="5.5" r="2.5"/><circle cx="17.5" cy="18.5" r="2.5"/><path d="m8.3 10.8 7-4M8.3 13.2l7 4"/>`,
  export:   `<path d="M12 3v12m-4.5-4L12 15.5 16.5 11"/><path d="M4.5 16v3.5A1.5 1.5 0 0 0 6 21h12a1.5 1.5 0 0 0 1.5-1.5V16"/>`,
  download: `<path d="M12 15.5v-12m-4.5 8L12 16l4.5-4.5"/><path d="M4.5 16v3.5A1.5 1.5 0 0 0 6 21h12a1.5 1.5 0 0 0 1.5-1.5V16"/>`,
  trash:    `<path d="M4.5 6.5h15M9.5 6V4.5A1.5 1.5 0 0 1 11 3h2a1.5 1.5 0 0 1 1.5 1.5V6M6.5 6.5 7.5 20a1.5 1.5 0 0 0 1.5 1.4h6a1.5 1.5 0 0 0 1.5-1.4l1-13.5"/>`,
  lock:     `<rect x="5" y="10.5" width="14" height="10" rx="1.8"/><path d="M8 10.5V7.5a4 4 0 0 1 8 0v3"/><circle cx="12" cy="15.5" r="1.4" fill="currentColor" stroke="none"/>`,
  terminal: `<rect x="3" y="4.5" width="18" height="15" rx="1.6"/><path d="m7 9 3.5 3L7 15M12.5 15H17"/>`,
  code:     `<path d="m8.5 8-4 4 4 4M15.5 8l4 4-4 4"/>`,
  file:     `<path d="M13.5 3H7a1.5 1.5 0 0 0-1.5 1.5v15A1.5 1.5 0 0 0 7 21h10a1.5 1.5 0 0 0 1.5-1.5V8.5z"/><path d="M13.5 3v5.5h5"/>`,
  diff:     `<path d="M7 4.5v9M7 4.5h6M4.5 17a2.5 2.5 0 1 0 5 0 2.5 2.5 0 0 0-5 0"/><path d="M17 19.5v-9m0 9h-6m9-13a2.5 2.5 0 1 0-5 0 2.5 2.5 0 0 0 5 0"/>`,
  copy:     `<rect x="8.5" y="8.5" width="12" height="12" rx="1.6"/><path d="M15.5 8.5v-3A1.5 1.5 0 0 0 14 4H5.5A1.5 1.5 0 0 0 4 5.5V14a1.5 1.5 0 0 0 1.5 1.5h3"/>`,
  fork:     `<circle cx="6" cy="6" r="2.4"/><circle cx="6" cy="18" r="2.4"/><circle cx="18" cy="8" r="2.4"/><path d="M6 8.4v7.2M18 10.4c0 4-4.5 5.1-8 5.6"/>`,
  steps:    `<circle cx="6" cy="5" r="1.8"/><circle cx="6" cy="12" r="1.8"/><circle cx="6" cy="19" r="1.8"/><path d="M6 6.8v3.4M6 13.8v3.4M10.5 5H20M10.5 12H20M10.5 19H20"/>`,
  refresh:  `<path d="M20 12a8 8 0 1 1-2.5-5.8L20 8"/><path d="M20 3.5V8h-4.5"/>`,
  restart:  `<path d="M4 12a8 8 0 1 0 2.5-5.8L4 8"/><path d="M4 3.5V8h4.5"/>`,
  cloud:    `<path d="M7 18.5h10a4 4 0 0 0 .6-7.9 5.5 5.5 0 0 0-10.8-1A4.5 4.5 0 0 0 7 18.5z"/>`,
  globe:    `<circle cx="12" cy="12" r="8.5"/><path d="M3.5 12h17M12 3.5c-5.5 5.5-5.5 11.5 0 17 5.5-5.5 5.5-11.5 0-17z"/>`,
  eye:      `<path d="M2.5 12S6 5.5 12 5.5 21.5 12 21.5 12 18 18.5 12 18.5 2.5 12 2.5 12z"/><circle cx="12" cy="12" r="3"/>`,
  hidden:   `<path d="M4.5 4.5c3 2.5 9.5 2.5 15 15M10 6c.7-.2 1.3-.3 2-.3 5 0 8 5.5 8.5 6.3a19.5 19.5 0 0 1-2.5 3M14 15.5a3.5 3.5 0 0 1-4.5.5"/>`,

  // ---- composer / tools ----
  send:     `<path d="m4.5 11.5 15-7-5.5 15-2.5-6z"/><path d="m11.5 13.5 8-9"/>`,
  attach:   `<path d="m15.5 6.5-7.5 7.5a3 3 0 0 0 4.2 4.2l7.5-7.5a5 5 0 0 0-7-7L5 11.2a7 7 0 0 0 9.8 9.9l6-6"/>`,
  image:    `<rect x="3.5" y="4.5" width="17" height="15" rx="1.6"/><circle cx="9" cy="10" r="1.8"/><path d="m5 18 5-5 3 3 3.5-3.5L20.5 16"/>`,
  stop:     `<rect x="6.5" y="6.5" width="11" height="11" rx="1.4" fill="currentColor" stroke="none"/>`,
  play:     `<path d="M8 5.5v13l11-6.5z" fill="currentColor" stroke="none"/>`,
  keyboard: `<rect x="3" y="6.5" width="18" height="11" rx="1.8"/><path d="M7 10.2h.01M11 10.2h.01M15 10.2h.01M7 14h.01M17 14h.01M10 14h4"/>`,
  sparkle:  `<path d="M12 4c.8 4 2.5 5.7 6.5 6.5-4 .8-5.7 2.5-6.5 6.5-.8-4-2.5-5.7-6.5-6.5 4-.8 5.7-2.5 6.5-6.5z"/><path d="M18.5 14.5c.4 2 1.2 2.8 3.2 3.2-2 .4-2.8 1.2-3.2 3.2-.4-2-1.2-2.8-3.2-3.2 2-.4 2.8-1.2 3.2-3.2z"/>`,
  bolt:     `<path d="M13 3 5.5 13.5H11L10 21l7.5-10.5H12z"/>`,
  brain:    `<path d="M9.5 4.5A3 3 0 0 0 5 8c-1.5.5-2.5 2-2.5 3.5S3.5 15 5 15.5c.5 2.5 2 4 4.5 4.5 1.5.3 2.5-.3 2.5-2V7c0-1.7-1-2.2-2.5-2.5z"/><path d="M14.5 4.5A3 3 0 0 1 19 8c1.5.5 2.5 2 2.5 3.5s-1 3.5-2.5 4c-.5 2.5-2 4-4.5 4.5-1.5.3-2.5-.3-2.5-2V7c0-1.7 1-2.2 2.5-2.5z"/>`,
  ask:      `<circle cx="12" cy="12" r="8.5"/><path d="M9.5 9.3A2.6 2.6 0 0 1 12 7.5c1.5 0 2.7 1 2.7 2.3 0 1.7-1.6 2-2.7 3v.9"/><circle cx="12" cy="17" r="1" fill="currentColor" stroke="none"/>`,
  plan:     `<path d="M8 6h12M8 12h12M8 18h12"/><path d="M4 6h.01M4 12h.01M4 18h.01"/>`,
  bypass:   `<circle cx="12" cy="12" r="8.5"/><path d="m6 6 12 12"/>`,
  edit:     `<path d="m14.5 5.5 4 4L8 20H4v-4z"/><path d="m12.5 7.5 4 4"/>`,
  warn:     `<path d="M12 4 2.5 19.5h19z"/><path d="M12 10v4.5"/><circle cx="12" cy="17" r="1" fill="currentColor" stroke="none"/>`,
  info:     `<circle cx="12" cy="12" r="8.5"/><path d="M12 11v5"/><circle cx="12" cy="8" r="1" fill="currentColor" stroke="none"/>`,
  mcp:      `<path d="M7 8.5a5 5 0 0 1 10 0v7h1.5a1.5 1.5 0 0 1 0 3h-13a1.5 1.5 0 0 1 0-3H7z"/><circle cx="12" cy="8.5" r="1.5"/>`,
  memory:   `<rect x="4" y="7" width="16" height="10" rx="1.6"/><path d="M8 10.5h.01M12 10.5h.01M16 10.5h.01M8 13.5h8M7 20h2m3 0h2m3 0h2"/>`,
  skill:    `<path d="M12 3.5 4.5 8v8L12 20.5 19.5 16V8z"/><path d="M12 12 19.5 8M12 12 4.5 8M12 12v8.5"/>`,
  subagent: `<circle cx="12" cy="5.5" r="2.5"/><circle cx="5.5" cy="18.5" r="2.5"/><circle cx="18.5" cy="18.5" r="2.5"/><path d="M10.5 7.5 7 16M13.5 7.5 17 16M8 18.5h8"/>`,
  rules:    `<path d="M5 4.5h11l3 3v12a1.5 1.5 0 0 1-1.5 1.5h-12A1.5 1.5 0 0 1 4 19.5v-13A1.5 1.5 0 0 1 5 4.5z"/><path d="M8.5 11h7M8.5 14.5h7M8.5 7.5h3"/>`,
  hooks:    `<path d="M14.5 4a5.5 5.5 0 1 0 5.5 5.5h-3a2.5 2.5 0 1 1-2.5-2.5z"/><circle cx="14.5" cy="9.5" r="1.2" fill="currentColor" stroke="none"/>`,
  goal:     `<circle cx="12" cy="12" r="8.5"/><circle cx="12" cy="12" r="5"/><circle cx="12" cy="12" r="1.6" fill="currentColor" stroke="none"/>`,
  filter:   `<path d="M4 5h16l-6.5 7.5V19l-3 1.5v-8z"/>`,
  bell:     `<path d="M17 9.5a5 5 0 1 0-10 0c0 5-2 6-2 6h14s-2-1-2-6z"/><path d="M10 19a2.2 2.2 0 0 0 4 0"/>`,
  wrap:     `<path d="M4 6h16M4 10h10M4 14h10"/><path d="m17 13 2.5 2.5L17 18M4 18h8"/>`,

  // ---- added for the glyph sweep ----
  focus:    `<path d="M8 3.5H5.5A2 2 0 0 0 3.5 5.5V8M16 3.5h2.5a2 2 0 0 1 2 2V8M8 20.5H5.5a2 2 0 0 1-2-2V16M16 20.5h2.5a2 2 0 0 0 2-2V16"/>`,
  grid:     `<rect x="3" y="3" width="8" height="8" rx="1.2"/><rect x="13" y="3" width="8" height="8" rx="1.2"/><rect x="3" y="13" width="8" height="8" rx="1.2"/><rect x="13" y="13" width="8" height="8" rx="1.2"/>`,
  rows:     `<rect x="3" y="4.5" width="18" height="15" rx="1.5"/><path d="M3 12h18"/>`,
  box:      `<rect x="4.5" y="4.5" width="15" height="15" rx="2.2"/>`,
  boxCheck: `<rect x="4.5" y="4.5" width="15" height="15" rx="2.2"/><path d="m8.5 12.2 2.6 2.6 5-5.8"/>`,
  moon:     `<path d="M20 13.8A8.5 8.5 0 1 1 10.2 4a7 7 0 0 0 9.8 9.8z"/>`,
  hex:      `<path d="M12 3.5 19.5 7.8v8.4L12 20.5 4.5 16.2V7.8z"/>`,
  diamond:  `<path d="M12 3.5 19.5 12 12 20.5 4.5 12z"/>`,
  asterisk: `<path d="M12 4v16M5.1 8l13.8 8M18.9 8 5.1 16"/>`,
  lvl1:     `<circle cx="5" cy="12" r="2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="2"/><circle cx="19" cy="12" r="2"/>`,
  lvl2:     `<circle cx="5" cy="12" r="2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="2"/>`,
  lvl3:     `<circle cx="5" cy="12" r="2" fill="currentColor" stroke="none"/><circle cx="12" cy="12" r="2" fill="currentColor" stroke="none"/><circle cx="19" cy="12" r="2" fill="currentColor" stroke="none"/>`,
  swap:     `<path d="M8 8h11m-3.5-3.5L19 8l-3.5 3.5M16 16H5m3.5-3.5L5 16l3.5 3.5"/>`,
  moveR:    `<path d="M4 7h10M4 12h7M4 17h10"/><path d="m16.5 9 3.5 3-3.5 3"/>`,
  msg:      `<path d="M4.5 5.5h15v10h-10L5 19z"/>`,
  dot:      `<circle cx="12" cy="12" r="6" fill="currentColor" stroke="none"/>`,
};

window.I = I;
