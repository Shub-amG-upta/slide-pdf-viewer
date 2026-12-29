import type { Engine, EngineEvents } from './engine';

declare function acquireVsCodeApi(): { postMessage(m: unknown): void; getState(): State | undefined; setState(s: State): void };
interface State {
  page: number;
  sidebar: boolean;
}

const vscode = acquireVsCodeApi();
const { kind, legacy, dist } = document.body.dataset as { kind: 'pdf' | 'slides'; legacy: string; dist: string };
const noun = kind === 'pdf' ? 'Page' : 'Slide';
const state: State = { page: 0, sidebar: true, ...vscode.getState() };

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
  close: 'M4 4l8 8M12 4l-8 8',
};
const button = (id: string, title: string, i: keyof typeof ICONS) =>
  `<button id="${id}" title="${title}" aria-label="${title}">${icon(ICONS[i])}</button>`;
const mod = /Mac/.test(navigator.platform) ? '⌘' : 'Ctrl+';

document.body.insertAdjacentHTML(
  'afterbegin',
  `<header id="bar" role="toolbar" aria-label="Viewer controls">
    ${button('toggle', 'Toggle thumbnails', 'sidebar')}
    <span class="gap"></span>
    ${button('prev', `Previous ${noun.toLowerCase()}`, 'up')}${button('next', `Next ${noun.toLowerCase()}`, 'down')}
    <input id="num" inputmode="numeric" aria-label="${noun} number" value="1"><span id="total">/ –</span>
    <span class="gap"></span>
    ${button('out', `Zoom out (${mod}-)`, 'minus')}<span id="zoom">100%</span>${button('in', `Zoom in (${mod}=)`, 'plus')}
    ${button('fitw', `Fit width (${mod}0)`, 'width')}${button('fitp', `Fit whole ${noun.toLowerCase()}`, 'page')}
    <span class="grow"></span>
    ${button('search', `Find (${mod}F)`, 'search')}${button('play', 'Present', 'play')}${button('ext', 'Open in default app', 'external')}
  </header>
  <div id="find" role="search" hidden>
    <input id="query" placeholder="Find in document" aria-label="Find in document"><span id="hits" aria-live="polite"></span>
    ${button('fprev', 'Previous match (Shift+Enter)', 'up')}${button('fnext', 'Next match (Enter)', 'down')}${button('fclose', 'Close (Esc)', 'close')}
  </div>
  <main><nav id="thumbs" aria-label="Thumbnails"></nav><div id="stage"><div id="view" tabindex="0"></div><div id="msg" role="status">Loading…</div></div></main>
  <div id="show" hidden tabindex="-1" aria-label="Present mode"><div id="showSlide"></div><div id="showNum"></div></div>`,
);

const $ = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const view = $<HTMLDivElement>('view');
const thumbs = $('thumbs');
const num = $<HTMLInputElement>('num');
const query = $<HTMLInputElement>('query');

let engine: Engine | undefined;
let loaded = false;
let givePassword: ((p?: string) => void) | undefined;

// ---------- status ----------
function message(text: string, action?: { label: string; run(): void }) {
  const box = $('msg');
  box.replaceChildren(text);
  if (action) {
    const b = document.createElement('button');
    b.className = 'primary';
    b.textContent = action.label;
    b.onclick = action.run;
    box.append(b);
  }
  box.hidden = !text;
}
const openOutside = { label: 'Open in default app', run: () => vscode.postMessage({ type: 'openExternal' }) };

function setPage(index: number) {
  if (!loaded || !engine) return;
  state.page = index;
  vscode.setState(state);
  if (document.activeElement !== num) num.value = String(index + 1);
  thumbs.querySelector('[aria-current]')?.removeAttribute('aria-current');
  const el = thumbs.children[index] as HTMLElement | undefined;
  el?.setAttribute('aria-current', 'true');
  el?.scrollIntoView({ block: 'nearest' });
}
const go = (index: number) => {
  if (!engine?.count) return;
  const i = Math.max(0, Math.min(engine.count - 1, index));
  engine.goTo(i);
  setPage(i);
};

// ---------- thumbnails (drawn only while visible) ----------
const THUMB = 132;
const cleanups = new Map<Element, () => void>();
const wanted = new Set<Element>();
const watcher = new IntersectionObserver(
  (entries) => {
    for (const e of entries) {
      if (e.isIntersecting) {
        wanted.add(e.target);
        void drawThumb(e.target as HTMLElement);
      } else {
        wanted.delete(e.target);
        cleanups.get(e.target)?.();
        cleanups.delete(e.target);
      }
    }
  },
  { root: thumbs, rootMargin: '400px 0px' },
);
async function drawThumb(item: HTMLElement) {
  if (!engine || cleanups.has(item)) return;
  const index = Number(item.dataset.i);
  const box = item.firstElementChild as HTMLElement;
  cleanups.set(item, () => {});
  try {
    box.style.aspectRatio = String(await engine.aspectOf(index));
    const done = await engine.draw(index, box, THUMB);
    if (wanted.has(item) && item.isConnected) cleanups.set(item, done);
    else done();
  } catch (e) {
    console.warn(`thumbnail ${index + 1}`, e);
  }
}
function buildThumbs() {
  watcher.disconnect();
  cleanups.forEach((c) => c());
  cleanups.clear();
  wanted.clear();
  thumbs.replaceChildren(
    ...Array.from({ length: engine!.count }, (_, i) => {
      const b = document.createElement('button');
      b.dataset.i = String(i);
      b.setAttribute('aria-label', `${noun} ${i + 1}`);
      const box = document.createElement('span');
      box.className = 'thumb';
      box.style.aspectRatio = String(engine!.aspect);
      const label = document.createElement('span');
      label.textContent = String(i + 1);
      b.append(box, label);
      b.onclick = () => go(i);
      watcher.observe(b);
      return b;
    }),
  );
}
function setSidebar(open: boolean) {
  state.sidebar = open;
  vscode.setState(state);
  thumbs.hidden = !open;
  $('toggle').setAttribute('aria-pressed', String(open));
}

// ---------- find ----------
let typing = 0;
function openFind() {
  $('find').hidden = false;
  query.focus();
  query.select();
}
function closeFind() {
  $('find').hidden = true;
  $('hits').textContent = '';
  engine?.clearFind();
  view.focus();
}
const step = (d: 1 | -1) => query.value && engine?.find(query.value, d);

// ---------- present ----------
let showing = -1;
let showDone: (() => void) | undefined;
let showJob = 0;
let zenMode = false;
async function drawShow() {
  if (!engine || showing < 0) return;
  const job = ++showJob;
  const index = showing;
  const show = $('show');
  const ratio = await engine.aspectOf(index);
  const width = Math.floor(Math.min(show.clientWidth, show.clientHeight * ratio));
  const next = document.createElement('div');
  next.style.cssText = `width:${width}px;height:${Math.floor(width / ratio)}px`;
  // Drawn off to the side first, so there is no blank flash between slides.
  next.className = 'pending';
  show.append(next);
  const done = await engine.draw(index, next, width);
  if (job !== showJob || showing < 0) {
    done();
    next.remove();
    return;
  }
  showDone?.();
  showDone = done;
  next.className = '';
  next.id = 'showSlide';
  $('showSlide').replaceWith(next);
  $('showNum').textContent = `${index + 1} / ${engine.count}`;
}
function present() {
  if (!engine?.count || showing >= 0) return;
  showing = engine.current;
  $('show').hidden = false;
  $('show').focus();
  void drawShow();
  // True full screen when the webview allows it, otherwise VS Code's Zen Mode.
  const zen = () => {
    zenMode = true;
    vscode.postMessage({ type: 'presentStart' });
  };
  if (document.fullscreenEnabled) $('show').requestFullscreen().catch(zen);
  else zen();
}
document.addEventListener('fullscreenchange', () => {
  if (!document.fullscreenElement) endPresent();
});
function endPresent() {
  if (showing < 0) return;
  const at = showing;
  showing = -1;
  showDone?.();
  showDone = undefined;
  $('showSlide').replaceChildren();
  $('show').hidden = true;
  if (document.fullscreenElement) void document.exitFullscreen();
  if (zenMode) vscode.postMessage({ type: 'presentEnd' });
  zenMode = false;
  go(at);
  view.focus();
}
function showStep(d: number) {
  const n = Math.max(0, Math.min(engine!.count - 1, showing + d));
  if (n !== showing) {
    showing = n;
    void drawShow();
  }
}
new ResizeObserver(() => void drawShow()).observe($('show'));

// ---------- wiring ----------
const commands: Record<string, () => void> = {
  zoomIn: () => engine?.zoomBy(1),
  zoomOut: () => engine?.zoomBy(-1),
  fitWidth: () => engine?.fit('width'),
  find: openFind,
  present,
};
$('toggle').onclick = () => setSidebar(!state.sidebar);
$('prev').onclick = () => go(engine!.current - 1);
$('next').onclick = () => go(engine!.current + 1);
$('out').onclick = commands.zoomOut;
$('in').onclick = commands.zoomIn;
$('fitw').onclick = commands.fitWidth;
$('fitp').onclick = () => engine?.fit('page');
$('search').onclick = () => ($('find').hidden ? openFind() : closeFind());
$('play').onclick = present;
$('ext').onclick = openOutside.run;
$('fnext').onclick = () => step(1);
$('fprev').onclick = () => step(-1);
$('fclose').onclick = closeFind;
$('show').onclick = () => showStep(1);
num.onfocus = () => num.select();
num.onchange = () => {
  const n = parseInt(num.value, 10);
  num.blur();
  if (Number.isFinite(n)) go(n - 1);
  else num.value = String((engine?.current ?? 0) + 1);
};
query.oninput = () => {
  clearTimeout(typing);
  typing = window.setTimeout(() => {
    if (query.value) engine?.find(query.value, 0);
    else {
      engine?.clearFind();
      $('hits').textContent = '';
    }
  }, 180);
};
query.onkeydown = (e) => {
  if (e.key === 'Enter') step(e.shiftKey ? -1 : 1);
};

// Capture phase, and stopped here: VS Code also listens, and in Zen Mode it reads Esc as the
// first half of "Esc Esc" and then swallows the next shortcut.
window.addEventListener(
  'keydown',
  (e) => {
    if (showing < 0 || e.metaKey || e.ctrlKey || e.altKey) return;
    if (['ArrowRight', 'ArrowDown', 'PageDown', ' ', 'Enter'].includes(e.key)) showStep(1);
    else if (['ArrowLeft', 'ArrowUp', 'PageUp', 'Backspace'].includes(e.key)) showStep(-1);
    else if (e.key === 'Home') showStep(-Infinity);
    else if (e.key === 'End') showStep(Infinity);
    else if (e.key === 'Escape') endPresent();
    else return;
    e.preventDefault();
    e.stopImmediatePropagation();
  },
  true,
);
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('find').hidden) return closeFind();
  if (e.metaKey || e.ctrlKey || e.altKey || (e.target as HTMLElement).tagName === 'INPUT') return;
  if (e.key === 'ArrowRight' || e.key === 'PageDown') go(engine!.current + 1);
  else if (e.key === 'ArrowLeft' || e.key === 'PageUp') go(engine!.current - 1);
  else if (e.key === 'Home') go(0);
  else if (e.key === 'End') go(engine!.count - 1);
  else return;
  e.preventDefault();
});

// ---------- loading ----------
const events: EngineEvents = {
  page: setPage,
  zoom: (label) => ($('zoom').textContent = label),
  matches: (current, total) => ($('hits').textContent = query.value ? (total ? `${current} of ${total}` : 'No results') : ''),
};
let queue: Promise<void> = Promise.resolve();
async function load(bytes: Uint8Array, reload: boolean) {
  try {
    engine ??=
      kind === 'pdf'
        ? await (await import('./pdf')).createPdfEngine(view, dist, events, (wrong) => {
            vscode.postMessage({ type: 'password', wrong });
            return new Promise((r) => (givePassword = r));
          })
        : await (await import('./slides')).createSlidesEngine(view, dist, events);
    const page = state.page;
    loaded = false;
    await engine.load(bytes);
    loaded = true;
    message('');
    $('total').textContent = `/ ${engine.count}`;
    buildThumbs();
    if (!$('find').hidden && query.value) engine.find(query.value, 0);
    go(page);
    if (showing >= 0) {
      showing = Math.min(showing, engine.count - 1);
      void drawShow();
    }
  } catch (e) {
    console.error(e);
    // A half-written file during a rebuild must not wipe a good view.
    if (reload && engine?.count) loaded = true;
    else message(`Could not open this file: ${e instanceof Error ? e.message : e}`, openOutside);
  }
}

window.addEventListener('message', (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'data') queue = queue.then(() => load(m.bytes, m.reload));
  else if (m.type === 'error') message(`Could not open this file: ${m.message}`, openOutside);
  else if (m.type === 'password') givePassword?.(m.password);
  else if (m.type === 'command') commands[m.name]?.();
});

setSidebar(state.sidebar);
if (legacy === 'true') {
  document.body.classList.add('empty');
  message('This is the old .ppt format, which can’t be shown here. Open it in PowerPoint and save it as .pptx.', openOutside);
} else {
  vscode.postMessage({ type: 'ready' });
}
