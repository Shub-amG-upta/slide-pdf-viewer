const icon = (d: string) => `<svg viewBox="0 0 16 16" aria-hidden="true"><path d="${d}"/></svg>`;
const ICONS = {
  sidebar: 'M2 3h12v10H2zM6 3v10',
  up: 'M4 10l4-4 4 4',
  down: 'M4 6l4 4 4-4',
  minus: 'M3 8h10',
  plus: 'M3 8h10M8 3v10',
  width: 'M2 3v10M14 3v10M4 8h8M6 6L4 8l2 2M10 6l2 2-2 2',
  page: 'M4 2h8v12H4zM8 5v6M6.5 6.5L8 5l1.5 1.5M6.5 9.5L8 11l1.5-1.5',
  search: 'M7 2.5a4.5 4.5 0 100 9 4.5 4.5 0 000-9zM10.3 10.3L14 14',
  play: 'M4 3l9 5-9 5z',
  external: 'M9 2.5h4.5V7M13.5 2.5L7.5 8.5M12 9.5v4H2.5V4h4',
  save: 'M8 2v8M5 7l3 3 3-3M3 13.5h10',
  close: 'M4 4l8 8M12 4l-8 8',
};
export const button = (id: string, title: string, i: keyof typeof ICONS) =>
  `<button id="${id}" title="${title}" aria-label="${title}">${icon(ICONS[i])}</button>`;
export const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+';
export const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
export const findBox = `<div id="find" role="search" hidden>
    <input id="query" placeholder="Find in document" aria-label="Find in document"><span id="hits" aria-live="polite"></span>
    ${button('fprev', 'Previous match (Shift+Enter)', 'up')}${button('fnext', 'Next match (Enter)', 'down')}${button('fclose', 'Close (Esc)', 'close')}
  </div>`;
