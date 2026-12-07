/** Inline icons, so the panel needs no icon font and no extra requests. */

const icon = (body: string) =>
  `<svg class="icon" viewBox="0 0 16 16" fill="none" stroke="currentColor" stroke-width="1.4" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

/** A 24-unit drawing, for shapes that need the finer grid (the settings cog). */
const icon24 = (body: string) =>
  `<svg class="icon" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">${body}</svg>`;

export const icons = {
  copy: icon('<rect x="5.5" y="5.5" width="8" height="8" rx="1.5"/><path d="M10.5 5.5V4A1.5 1.5 0 0 0 9 2.5H4A1.5 1.5 0 0 0 2.5 4v5A1.5 1.5 0 0 0 4 10.5h1.5"/>'),
  retry: icon('<path d="M13.5 8a5.5 5.5 0 1 1-1.6-3.9"/><path d="M13.5 2.5v3h-3"/>'),
  mic: icon('<rect x="6" y="2" width="4" height="7.5" rx="2"/><path d="M3.5 7.5a4.5 4.5 0 0 0 9 0M8 12v2"/>'),
  wave: icon('<path d="M2.5 8v0M5 6v4M7.5 3.5v9M10 5.5v5M12.5 7v2"/>'),
  lock: icon('<rect x="3.5" y="7" width="9" height="6.5" rx="1.5"/><path d="M5.5 7V5a2.5 2.5 0 0 1 5 0v2"/>'),
  download: icon('<path d="M8 2.5v8M4.5 7 8 10.5 11.5 7M3 13.5h10"/>'),
  save: icon('<path d="M3 3.5A1 1 0 0 1 4 2.5h6.5L13 5v7.5a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1z"/><path d="M5.5 2.5v3h4v-3M5.5 13.5v-4h5v4"/>'),
  play: icon('<path d="M5 3.5v9l7-4.5z"/>'),
  speaker: icon('<path d="M2.5 6.2h2.2L8 3.5v9L4.7 9.8H2.5z"/><path d="M10.5 6a2.8 2.8 0 0 1 0 4M12.3 4.2a5.3 5.3 0 0 1 0 7.6"/>'),
  queue: icon('<path d="M3 4h10M3 8h10M3 12h6"/>'),
  insert: icon('<path d="M8 2.5v7M5 6.5l3 3 3-3"/><path d="M3 12.5h10"/>'),
  user: icon('<circle cx="8" cy="5.5" r="2.5"/><path d="M3 13.5a5 5 0 0 1 10 0"/>'),
  chat: icon('<path d="M3 3.5h10a1 1 0 0 1 1 1V10a1 1 0 0 1-1 1H7l-3 2.5V11H3a1 1 0 0 1-1-1V4.5a1 1 0 0 1 1-1z"/>'),
  agent: icon('<rect x="3" y="5" width="10" height="8" rx="2"/><path d="M8 2.5V5M6 9h.01M10 9h.01"/>'),
  table: icon('<circle cx="8" cy="8" r="2.6"/><circle cx="8" cy="2.6" r="1.1"/><circle cx="13.2" cy="9.6" r="1.1"/><circle cx="2.8" cy="9.6" r="1.1"/><circle cx="8" cy="13.6" r="1.1"/>'),
  eyeSmall: icon('<path d="M1.5 8s2.4-4.5 6.5-4.5S14.5 8 14.5 8 12.1 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="1.8"/>'),
  gauge: icon('<path d="M2.5 11a5.5 5.5 0 1 1 11 0"/><path d="M8 11l2.6-3.2"/><circle cx="8" cy="11" r=".7" fill="currentColor"/>'),
  brain: icon('<path d="M6 13.5V3.5a2 2 0 0 0-3.5 1.4A2.2 2.2 0 0 0 2 8.6a2.2 2.2 0 0 0 1.3 3.2A2 2 0 0 0 6 13.5zM10 13.5V3.5a2 2 0 0 1 3.5 1.4A2.2 2.2 0 0 1 14 8.6a2.2 2.2 0 0 1-1.3 3.2A2 2 0 0 1 10 13.5z"/>'),
  sparkles: icon('<path d="M8 1.8c.3 3 2 5 5.2 5.8-3.2.9-4.9 2.8-5.2 5.8-.3-3-2-4.9-5.2-5.8C6 6.8 7.7 4.8 8 1.8z"/>'),
  logout: icon('<path d="M6 13.5H3.5a1 1 0 0 1-1-1v-9a1 1 0 0 1 1-1H6M10 11l3-3-3-3M13 8H6"/>'),
  plus: icon('<path d="M8 3v10M3 8h10"/>'),
  history: icon('<path d="M2.5 8a5.5 5.5 0 1 0 1.8-4L2.5 5.6"/><path d="M2.5 2.6v3h3"/><path d="M8 5v3.2l2 1.3"/>'),
  more: icon('<circle cx="3.5" cy="8" r=".6" fill="currentColor"/><circle cx="8" cy="8" r=".6" fill="currentColor"/><circle cx="12.5" cy="8" r=".6" fill="currentColor"/>'),
  send: icon('<path d="M8 13V3M3.5 7.5 8 3l4.5 4.5"/>'),
  stop: '<svg class="icon" viewBox="0 0 16 16" aria-hidden="true"><rect x="3.5" y="3.5" width="9" height="9" rx="2" fill="currentColor"/></svg>',
  micOff: icon('<path d="M2.5 2.5l11 11M6 4.2A2 2 0 0 1 10 4v3.6M10 9.6A2 2 0 0 1 6 9.5V7"/><path d="M3.5 7.5a4.5 4.5 0 0 0 7.6 3.3M12.5 7.5a4.4 4.4 0 0 1-.3 1.6M8 12v2"/>'),
  sliders: icon('<path d="M2.5 4.5h6M11.5 4.5h2M2.5 11.5h2M7.5 11.5h6"/><circle cx="10" cy="4.5" r="1.5"/><circle cx="6" cy="11.5" r="1.5"/>'),
  clip: icon('<path d="M13 7.6 8 12.6a3.2 3.2 0 0 1-4.6-4.6l5.3-5.3a2.1 2.1 0 0 1 3 3L6.5 10.9a1.1 1.1 0 0 1-1.5-1.5l4.6-4.6"/>'),
  slash: icon('<path d="M10.5 2.5 5.5 13.5"/>'),
  updown: icon('<path d="m5.5 6 2.5-2.5L10.5 6M5.5 10l2.5 2.5 2.5-2.5"/>'),
  selection: icon('<path d="M3 4.5h10M3 8h6M3 11.5h8"/><path d="M12 9.5v4M10 11.5h4"/>'),
  gear: icon24('<path d="M12.22 2h-.44a2 2 0 0 0-2 2v.18a2 2 0 0 1-1 1.73l-.43.25a2 2 0 0 1-2 0l-.15-.08a2 2 0 0 0-2.73.73l-.22.38a2 2 0 0 0 .73 2.73l.15.1a2 2 0 0 1 1 1.72v.51a2 2 0 0 1-1 1.74l-.15.09a2 2 0 0 0-.73 2.73l.22.38a2 2 0 0 0 2.73.73l.15-.08a2 2 0 0 1 2 0l.43.25a2 2 0 0 1 1 1.73V20a2 2 0 0 0 2 2h.44a2 2 0 0 0 2-2v-.18a2 2 0 0 1 1-1.73l.43-.25a2 2 0 0 1 2 0l.15.08a2 2 0 0 0 2.73-.73l.22-.39a2 2 0 0 0-.73-2.73l-.15-.08a2 2 0 0 1-1-1.74v-.5a2 2 0 0 1 1-1.74l.15-.09a2 2 0 0 0 .73-2.73l-.22-.38a2 2 0 0 0-2.73-.73l-.15.08a2 2 0 0 1-2 0l-.43-.25a2 2 0 0 1-1-1.73V4a2 2 0 0 0-2-2z"/><circle cx="12" cy="12" r="3"/>'),
  at: icon('<circle cx="8" cy="8" r="2.6"/><path d="M10.6 5.4V9a1.7 1.7 0 0 0 3.4 0V8a6 6 0 1 0-2.4 4.8"/>'),
  chevron: icon('<path d="m5 6.5 3 3 3-3"/>'),
  caret: icon('<path d="m6 4.5 3.5 3.5L6 11.5"/>'),
  check: icon('<path d="m3.5 8.5 3 3 6-7"/>'),
  close: icon('<path d="m4 4 8 8M12 4l-8 8"/>'),
  file: icon('<path d="M9 2H4.5A1.5 1.5 0 0 0 3 3.5v9A1.5 1.5 0 0 0 4.5 14h7a1.5 1.5 0 0 0 1.5-1.5V6z"/><path d="M9 2v4h4"/>'),
  terminal: icon('<path d="m3 4.5 3.5 3.5L3 11.5M8 12h5"/>'),
  tool: icon('<path d="M10.5 2.5a3 3 0 0 0-3.8 3.8L2.5 10.5v3h3l4.2-4.2a3 3 0 0 0 3.8-3.8L11.5 7.5l-2-.9-.9-2z"/>'),
  search: icon('<circle cx="7" cy="7" r="4.2"/><path d="m10.2 10.2 3.3 3.3"/>'),
  globe: icon('<circle cx="8" cy="8" r="5.8"/><path d="M2.2 8h11.6M8 2.2c2 1.8 2 9.8 0 11.6M8 2.2c-2 1.8-2 9.8 0 11.6"/>'),
  upload: icon('<path d="M8 10.5V2.5M5 5.5l3-3 3 3"/><path d="M2.5 10v1.5A2 2 0 0 0 4.5 13.5h7a2 2 0 0 0 2-2V10"/>'),
  info: icon('<circle cx="8" cy="8" r="6"/><path d="M8 7.2V11M8 5h.01"/>'),
  undo: icon('<path d="M5.5 3 2.5 6l3 3"/><path d="M2.5 6H10a3.5 3.5 0 0 1 0 7H6"/>'),
  eye: icon('<path d="M1.5 8S4 3.5 8 3.5 14.5 8 14.5 8 12 12.5 8 12.5 1.5 8 1.5 8z"/><circle cx="8" cy="8" r="2"/>'),
  pencil: icon('<path d="m10.5 3 2.5 2.5L6 12.5l-3 .5.5-3z"/>'),
  trash: icon('<path d="M3 4.5h10M6.5 4.5V3h3v1.5M4.5 4.5l.6 8.5h5.8l.6-8.5"/>'),
  shield: icon('<path d="M8 2 3 4v4c0 3 2.2 5 5 6 2.8-1 5-3 5-6V4z"/>'),
  plan: icon('<path d="M3 4h10M3 8h10M3 12h6"/>'),
  bolt: icon('<path d="M9 2 3.5 9H8l-1 5 5.5-7H8z"/>'),
  warn: icon('<path d="M8 2.5 1.8 13h12.4zM8 6.5v3M8 11.4v.1"/>'),
  key: icon('<circle cx="5.5" cy="10.5" r="3"/><path d="m7.7 8.3 5.3-5.3M11 5l2 2"/>'),
  cpu: icon('<rect x="4" y="4" width="8" height="8" rx="1.5"/><path d="M6.5 1.8V4M9.5 1.8V4M6.5 12v2.2M9.5 12v2.2M1.8 6.5H4M1.8 9.5H4M12 6.5h2.2M12 9.5h2.2"/>'),
  image: icon('<rect x="2.5" y="3" width="11" height="10" rx="1.6"/><circle cx="6" cy="6.5" r="1.1"/><path d="m3 12 3.6-3.4 2.4 2.2 1.8-1.6 2.7 2.6"/>'),
  bulb: icon('<path d="M6 12.5h4M6.6 14.5h2.8"/><path d="M8 1.8a4.2 4.2 0 0 0-2.6 7.5c.5.4.8 1 .8 1.6v.4h3.6v-.4c0-.6.3-1.2.8-1.6A4.2 4.2 0 0 0 8 1.8z"/>'),
  wand: icon('<path d="m2.5 13.5 7.5-7.5M10 6l1.5-1.5 1 1L11 7z"/><path d="M5.5 2.5v2M4.5 3.5h2M12.5 9.5v2M11.5 10.5h2M13 2.5v1M12.5 3h1"/>'),
  folder: icon('<path d="M2 4.5A1.5 1.5 0 0 1 3.5 3h3l1.5 2h4.5A1.5 1.5 0 0 1 14 6.5v5a1.5 1.5 0 0 1-1.5 1.5h-9A1.5 1.5 0 0 1 2 11.5z"/>'),
};

/**
 * Ditfa's one loading indicator: the blue four-point sparkle that turns and breathes (packages/ui spinner in the
 * Ditfa web app). The outer span breathes, the star turns; reduced motion leaves it still.
 */
export function sparkle(label = "Working", size = 14): string {
  return `<span class="ditfa-sparkle" role="status" aria-label="${label}" style="width:${size}px;height:${size}px"><svg viewBox="0 0 24 24" fill="currentColor" aria-hidden="true"><path d="M12 1.5c.55 5.4 3.6 8.95 9.5 10.5-5.9 1.55-8.95 5.1-9.5 10.5-.55-5.4-3.6-8.95-9.5-10.5C8.4 10.45 11.45 6.9 12 1.5Z"/></svg></span>`;
}
