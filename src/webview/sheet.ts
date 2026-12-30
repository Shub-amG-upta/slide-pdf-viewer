import * as XLSX from 'xlsx';
import type { CellObject, WorkBook, WorkSheet } from 'xlsx';
import { $, button, findBox, mod } from './ui';
import { key, readExtras, type CellStyle, type SheetExtras } from './xlsxStyles';

interface State {
  sheet?: string;
  zoom: number;
}
declare function acquireVsCodeApi(): { postMessage(m: unknown): void; getState(): State | undefined; setState(s: State): void };
const vscode = acquireVsCodeApi();
const state: State = { zoom: 1, ...vscode.getState() };
const isCsv = document.body.dataset.kind === 'csv';

document.body.insertAdjacentHTML(
  'afterbegin',
  `<header id="bar" role="toolbar" aria-label="Viewer controls">
    <span id="cellName">A1</span><div id="cellText" tabindex="0" aria-label="Cell contents"></div>
    ${button('out', `Zoom out (${mod}-)`, 'minus')}<button id="zoom" title="Reset zoom (${mod}0)">100%</button>${button('in', `Zoom in (${mod}=)`, 'plus')}
    <span class="gap"></span>
    ${button('search', `Find (${mod}F)`, 'search')}${button('ext', 'Open in default app', 'external')}
  </header>
  ${findBox}
  <main><div id="stage">
    <div id="view" tabindex="0" role="grid" aria-label="Sheet"><div id="grid"><div id="cells"></div><div id="cols"></div><div id="rows"></div><div id="corner"></div></div></div>
    <div id="msg" role="status">Loading…</div>
  </div></main>
  <footer id="foot"><div id="tabs" role="tablist" aria-label="Sheets"></div><span id="sums" aria-live="polite"></span></footer>`,
);
document.body.classList.add('sheet');
const view = $('view');
const query = $<HTMLInputElement>('query');

const HEAD_H = 22;
type Rows = (CellObject | undefined)[][];
interface Sheet {
  name: string;
  data: Rows;
  /** Used size, and the size drawn (a little larger, like Excel). */
  used: { rows: number; cols: number };
  rows: number;
  cols: number;
  /** Left / top edge of every column / row at 100% zoom, one extra at the end. */
  x: Float64Array;
  y: Float64Array;
  merges: XLSX.Range[];
  covered: Set<number>;
  extras: SheetExtras;
}
let book: WorkBook | undefined;
let extrasOf: (i: number) => SheetExtras;
let opened = new Map<string, Sheet>();
let sheet: Sheet | undefined;
let sel = { r: 0, c: 0, r2: 0, c2: 0 };

const colName = (c: number) => XLSX.utils.encode_col(c);
const textOf = (cell: CellObject | undefined) => {
  if (!cell) return '';
  // Files written by scripts can hold formulas with no saved result; showing the formula beats a blank cell.
  if (cell.t === 'z' || cell.v === undefined) return cell.f ? `=${cell.f}` : '';
  return cell.w ?? String(cell.v);
};
const numberOf = (cell: CellObject | undefined) => {
  if (cell?.t === 'n') return cell.v as number;
  // CSV cells are kept as written (leading zeros, long IDs), so read numbers from the text.
  if (isCsv && cell && /^\s*-?(\d+|\d{1,3}(,\d{3})+)?(\.\d+)?(e[+-]?\d+)?\s*$/i.test(String(cell.v)) && /\d/.test(String(cell.v))) return Number(String(cell.v).replace(/,/g, ''));
};

// ---------- reading ----------
async function read(bytes: Uint8Array): Promise<WorkBook> {
  if (isCsv) {
    let text: string;
    if ((bytes[0] === 0xff && bytes[1] === 0xfe) || (bytes[0] === 0xfe && bytes[1] === 0xff)) text = new TextDecoder(bytes[0] === 0xff ? 'utf-16le' : 'utf-16be').decode(bytes);
    else {
      try {
        text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      } catch {
        text = new TextDecoder('windows-1252').decode(bytes);
      }
    }
    return XLSX.read(text, { type: 'string', raw: true, dense: true });
  }
  const zipped = bytes[0] === 0x50 && bytes[1] === 0x4b;
  // Old .xls files may use a pre-Unicode character set; those tables are big, so only load them then.
  if (!zipped) XLSX.set_cptable(await import('xlsx/dist/cpexcel.full.mjs'));
  return XLSX.read(bytes, { type: 'array', dense: true, cellStyles: true, cellHTML: false, bookFiles: zipped });
}

function openSheet(name: string): Sheet {
  const known = opened.get(name);
  if (known) return known;
  const ws: WorkSheet = book!.Sheets[name] ?? {};
  const data = ((ws as { '!data'?: Rows })['!data'] ?? []) as Rows;
  const ref = ws['!ref'] ? XLSX.utils.decode_range(ws['!ref']) : { s: { r: 0, c: 0 }, e: { r: 0, c: 0 } };
  const extras = extrasOf(book!.SheetNames.indexOf(name));
  const used = { rows: ref.e.r + 1, cols: ref.e.c + 1 };
  const rows = Math.min(1048576, Math.max(used.rows + 5, 60));
  const cols = Math.min(16384, Math.max(used.cols + 2, 20));
  const widths = ws['!cols'];
  const x = new Float64Array(cols + 1);
  for (let c = 0; c < cols; c++) {
    const w = widths?.[c];
    // Widths are counted in characters, 7 pixels each in Excel's default font.
    let px = w?.hidden ? 0 : w?.width ? Math.round(w.width * 7) : (w?.wpx ?? 64);
    if (!widths && c < used.cols) {
      // The file gives no widths (CSV, pandas): fit a sample of rows from the whole sheet.
      let longest = 0;
      for (let r = 0, by = Math.max(1, Math.floor(used.rows / 300)); r < used.rows; r += by) longest = Math.max(longest, textOf(data[r]?.[c]).length);
      px = Math.max(56, Math.min(360, longest * 7.2 + 14));
    }
    x[c + 1] = x[c] + px;
  }
  const y = new Float64Array(rows + 1);
  const heights = ws['!rows'];
  for (let r = 0; r < rows; r++) y[r + 1] = y[r] + (heights?.[r]?.hidden ? 0 : (heights?.[r]?.hpx ?? 20));
  const merges = ws['!merges'] ?? [];
  const covered = new Set<number>();
  for (const m of merges) {
    if ((m.e.r - m.s.r + 1) * (m.e.c - m.s.c + 1) > 200_000) continue;
    for (let r = m.s.r; r <= m.e.r; r++) for (let c = m.s.c; c <= m.e.c; c++) covered.add(key(r, c));
  }
  const s: Sheet = { name, data, used, rows, cols, x, y, merges, covered, extras };
  opened.set(name, s);
  return s;
}

// ---------- drawing: only what is on screen ----------
/** Last index whose edge is at or before `at`. */
function indexAt(edges: Float64Array, at: number) {
  let lo = 0;
  let hi = edges.length - 2;
  while (lo < hi) {
    const mid = (lo + hi + 1) >> 1;
    if (edges[mid] <= at) lo = mid;
    else hi = mid - 1;
  }
  return lo;
}
const headW = () => Math.max(40, String(sheet!.rows).length * 8 + 14) * state.zoom;
const headH = () => HEAD_H * state.zoom;
function frozen() {
  const s = sheet!;
  const z = state.zoom;
  let { frozenRows: r, frozenCols: c } = s.extras;
  // A frozen part that fills the window would leave nothing to scroll.
  if (r >= s.rows || s.y[r] * z > view.clientHeight * 0.7) r = 0;
  if (c >= s.cols || s.x[c] * z > view.clientWidth * 0.7) c = 0;
  return { r, c };
}

let frame = 0;
const redraw = () => {
  cancelAnimationFrame(frame);
  frame = requestAnimationFrame(draw);
};
function draw() {
  if (!sheet) return;
  const { x, y, rows, cols } = sheet;
  const z = state.zoom;
  const hw = headW();
  const hh = headH();
  const f = frozen();
  const grid = $('grid');
  grid.style.cssText = `width:${hw + x[cols] * z}px;height:${hh + y[rows] * z}px;font-size:${14.67 * z}px`;
  const left = view.scrollLeft / z;
  const top = view.scrollTop / z;
  const r0 = indexAt(y, top);
  const r1 = indexAt(y, top + view.clientHeight / z);
  const c0 = indexAt(x, left);
  const c1 = indexAt(x, left + view.clientWidth / z);

  const layer = (id: string, ra: number, rb: number, ca: number, cb: number, w: number | null, h: number | null, heads: string) => {
    const el = $(id);
    el.style.width = w === null ? '100%' : `${w}px`;
    el.style.height = h === null ? '100%' : `${h}px`;
    el.innerHTML = heads + cellsHtml(ra, rb, ca, cb, hw, hh);
  };
  const { r: sr, c: sc, r2, c2 } = sel;
  const inCols = (c: number) => c >= Math.min(sc, c2) && c <= Math.max(sc, c2);
  const inRows = (r: number) => r >= Math.min(sr, r2) && r <= Math.max(sr, r2);
  const colHeads = (a: number, b: number) => {
    let h = '';
    for (let c = a; c <= b; c++) if (x[c + 1] > x[c]) h += `<div class="ch${inCols(c) ? ' on' : ''}" style="left:${hw + x[c] * z}px;width:${(x[c + 1] - x[c]) * z}px;height:${hh}px">${colName(c)}</div>`;
    return h;
  };
  const rowHeads = (a: number, b: number) => {
    let h = '';
    for (let r = a; r <= b; r++) if (y[r + 1] > y[r]) h += `<div class="rh${inRows(r) ? ' on' : ''}" style="top:${hh + y[r] * z}px;height:${(y[r + 1] - y[r]) * z}px;width:${hw}px">${r + 1}</div>`;
    return h;
  };
  layer('cells', r0, r1, c0, c1, null, null, '');
  layer('cols', 0, f.r - 1, c0, c1, null, hh + y[f.r] * z, `<div class="band" style="height:${hh}px"></div>` + colHeads(c0, c1));
  layer('rows', r0, r1, 0, f.c - 1, hw + x[f.c] * z, null, `<div class="band" style="width:${hw}px;height:100%"></div>` + rowHeads(r0, r1));
  layer('corner', 0, f.r - 1, 0, f.c - 1, hw + x[f.c] * z, hh + y[f.r] * z, `<div class="band" style="width:100%;height:${hh}px"></div><div class="band" style="width:${hw}px;height:100%"></div>` + colHeads(0, f.c - 1) + rowHeads(0, f.r - 1));
  for (const [id, on] of [['cols', f.r], ['rows', f.c], ['corner', f.r + f.c]] as [string, number][]) $(id).classList.toggle('frozen', on > 0);
}

const escape = (s: string) => s.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
function cellsHtml(ra: number, rb: number, ca: number, cb: number, hw: number, hh: number) {
  if (rb < ra || cb < ca) return '';
  const { x, y, data, merges, covered, extras, cols } = sheet!;
  const z = state.zoom;
  const px = (n: number) => `${hw + n * z}px`;
  const py = (n: number) => `${hh + n * z}px`;
  let html = '';
  // Grid lines first; filled cells cover them, as in Excel.
  const wide = (x[cb + 1] - x[ca]) * z;
  const tall = (y[rb + 1] - y[ra]) * z;
  for (let r = ra; r <= rb; r++) html += `<i style="left:${px(x[ca])};top:calc(${py(y[r + 1])} - 1px);width:${wide}px;height:1px"></i>`;
  for (let c = ca; c <= cb; c++) html += `<i style="top:${py(y[ra])};left:calc(${px(x[c + 1])} - 1px);height:${tall}px;width:1px"></i>`;

  const cell = (r: number, c: number, r2: number, c2: number, merged: boolean) => {
    const w = (x[c2 + 1] - x[c]) * z;
    const h = (y[r2 + 1] - y[r]) * z;
    if (w <= 0 || h <= 0) return;
    const value = data[r]?.[c];
    const text = textOf(value);
    const old = (value?.s as { patternType?: string; fgColor?: { rgb?: string } } | undefined) ?? undefined;
    const style: CellStyle | undefined =
      extras.styles.get(key(r, c)) ?? (old?.patternType === 'solid' && /^[0-9a-f]{6}$/i.test(old.fgColor?.rgb ?? '') ? { css: `background:#${old.fgColor!.rgb};`, filled: true } : undefined);
    if (!text && !style?.filled && !merged) return;
    const isNumber = numberOf(value) !== undefined;
    const align = style?.align ?? (isNumber ? 'right' : value?.t === 'b' || value?.t === 'e' ? 'center' : 'left');
    // Long text runs over empty neighbours; numbers never do (a cut-off number would mislead, so it gets "…").
    let room = w;
    if (text && !isNumber && !merged && !style?.wrap && align === 'left') {
      for (let n = c + 1; n < cols && room < 2000 && !textOf(data[r]?.[n]) && !covered.has(key(r, n)); n++) room += (x[n + 1] - x[n]) * z;
    }
    html +=
      `<div class="c${merged ? ' m' : ''}${style?.wrap ? ' w' : ''}${room > w ? ' o' : ''}" style="left:${px(x[c])};top:${py(y[r])};min-width:${w - (merged || style?.filled ? 0 : 1)}px;max-width:${room}px;height:${h - (merged || style?.filled ? 0 : 1)}px;` +
      `justify-content:${align === 'right' ? 'flex-end' : align === 'center' ? 'center' : 'flex-start'};text-align:${align};${style?.css ?? ''}"><span>${escape(text.length > 5000 ? text.slice(0, 5000) : text)}</span></div>`;
  };
  for (let r = ra; r <= rb; r++) {
    // Text that starts left of the window can still reach into it.
    if (y[r + 1] > y[r]) for (let c = ca - 1; c >= Math.max(0, ca - 30); c--) if (textOf(data[r]?.[c])) { if (!covered.has(key(r, c))) cell(r, c, r, c, false); break; }
    for (let c = ca; c <= cb; c++) if (!covered.has(key(r, c))) cell(r, c, r, c, false);
  }
  for (const m of merges) if (m.s.r <= rb && m.e.r >= ra && m.s.c <= cb && m.e.c >= ca) cell(m.s.r, m.s.c, Math.min(m.e.r, sheet!.rows - 1), Math.min(m.e.c, cols - 1), true);

  const b = box();
  if (b.r <= rb && b.r2 >= ra && b.c <= cb && b.c2 >= ca) {
    html += `<div class="sel" style="left:calc(${px(x[b.c])} - 1px);top:calc(${py(y[b.r])} - 1px);width:${(x[b.c2 + 1] - x[b.c]) * z}px;height:${(y[b.r2 + 1] - y[b.r]) * z}px"></div>`;
  }
  return html;
}

// ---------- selection ----------
/** The selection as an ordered box, grown to take in whole merged cells. */
function box() {
  const b = { r: Math.min(sel.r, sel.r2), c: Math.min(sel.c, sel.c2), r2: Math.max(sel.r, sel.r2), c2: Math.max(sel.c, sel.c2) };
  for (const m of sheet!.merges) {
    if (m.s.r <= b.r2 && m.e.r >= b.r && m.s.c <= b.c2 && m.e.c >= b.c) {
      b.r = Math.min(b.r, m.s.r);
      b.c = Math.min(b.c, m.s.c);
      b.r2 = Math.max(b.r2, m.e.r);
      b.c2 = Math.max(b.c2, m.e.c);
    }
  }
  b.r2 = Math.min(b.r2, sheet!.rows - 1);
  b.c2 = Math.min(b.c2, sheet!.cols - 1);
  return b;
}
function select(r: number, c: number, extend = false, reveal = true) {
  const s = sheet!;
  r = Math.max(0, Math.min(s.rows - 1, r));
  c = Math.max(0, Math.min(s.cols - 1, c));
  sel = extend ? { ...sel, r2: r, c2: c } : { r, c, r2: r, c2: c };
  if (reveal) {
    const z = state.zoom;
    const f = frozen();
    const show = (edges: Float64Array, i: number, fixed: number, head: number, size: number, at: number) => {
      if (i < fixed) return at;
      const start = edges[i] * z;
      const end = edges[i + 1] * z;
      if (start < at + edges[fixed] * z) return start - edges[fixed] * z;
      return end > at + size - head ? Math.min(start - edges[fixed] * z, end - size + head) : at;
    };
    view.scrollTop = show(s.y, r, f.r, headH(), view.clientHeight, view.scrollTop);
    view.scrollLeft = show(s.x, c, f.c, headW(), view.clientWidth, view.scrollLeft);
  }
  describe();
  redraw();
}
function describe() {
  const b = box();
  const cell = sheet!.data[b.r]?.[b.c];
  const single = !sheet!.merges.length ? sel.r === sel.r2 && sel.c === sel.c2 : colName(b.c) + b.r === colName(sel.c) + sel.r && sel.r === sel.r2 && sel.c === sel.c2;
  $('cellName').textContent = single ? `${colName(b.c)}${b.r + 1}` : `${colName(b.c)}${b.r + 1}:${colName(b.c2)}${b.r2 + 1}`;
  const line = $('cellText');
  const link = cell?.l?.Target;
  const text = cell?.f ? `=${cell.f}` : textOf(cell);
  if (link && /^(https?|mailto):/i.test(link)) {
    const a = document.createElement('a');
    a.href = a.title = link;
    a.textContent = text || link;
    line.replaceChildren(a);
  } else line.textContent = text;
  let count = 0;
  let numbers = 0;
  let sum = 0;
  if (!single) {
    for (let r = b.r; r <= Math.min(b.r2, sheet!.used.rows - 1); r++) {
      for (let c = b.c; c <= Math.min(b.c2, sheet!.used.cols - 1); c++) {
        const v = sheet!.data[r]?.[c];
        if (textOf(v)) count++;
        const n = numberOf(v);
        if (n !== undefined) {
          numbers++;
          sum += n;
        }
      }
    }
  }
  const show = (n: number) => n.toLocaleString(undefined, { maximumFractionDigits: 4 });
  $('sums').textContent = single ? '' : `${numbers ? `Average ${show(sum / numbers)}   Sum ${show(sum)}   ` : ''}Count ${show(count)}`;
}
function hit(e: MouseEvent) {
  const s = sheet!;
  const z = state.zoom;
  const f = frozen();
  const r = view.getBoundingClientRect();
  const px = e.clientX - r.left - headW();
  const py = e.clientY - r.top - headH();
  return {
    c: px < 0 ? -1 : indexAt(s.x, (px < s.x[f.c] * z ? px : px + view.scrollLeft) / z),
    r: py < 0 ? -1 : indexAt(s.y, (py < s.y[f.r] * z ? py : py + view.scrollTop) / z),
  };
}
let dragging = false;
view.addEventListener('mousedown', (e) => {
  if (!sheet || e.button || e.offsetX < 0) return;
  const r = view.getBoundingClientRect();
  if (e.clientX - r.left >= view.clientWidth || e.clientY - r.top >= view.clientHeight) return; // scroll bar
  const at = hit(e);
  if (at.r < 0 || at.c < 0) {
    sel = { r: Math.max(0, at.r), c: Math.max(0, at.c), r2: at.r < 0 ? sheet.rows - 1 : at.r, c2: at.c < 0 ? sheet.cols - 1 : at.c };
    describe();
    redraw();
  } else {
    dragging = true;
    select(at.r, at.c, e.shiftKey, false);
  }
  e.preventDefault();
  view.focus();
});
window.addEventListener('mousemove', (e) => {
  if (!dragging) return;
  if (!e.buttons) return void (dragging = false);
  const at = hit(e);
  if (at.r >= 0 && at.c >= 0 && (at.r !== sel.r2 || at.c !== sel.c2)) select(at.r, at.c, true);
});
window.addEventListener('mouseup', () => (dragging = false));
view.addEventListener('keydown', (e) => {
  if (!sheet) return;
  const { rows, cols } = sheet.used;
  const m = e.metaKey || e.ctrlKey;
  if (m && e.key.toLowerCase() === 'a') {
    sel = { r: 0, c: 0, r2: rows - 1, c2: cols - 1 };
    describe();
    redraw();
    return e.preventDefault();
  }
  const page = Math.max(1, Math.floor(view.clientHeight / (20 * state.zoom)) - 3);
  const b = box();
  const [r, c] = e.shiftKey ? [sel.r2, sel.c2] : [sel.r, sel.c];
  const next = (edges: Float64Array, i: number, d: 1 | -1) => {
    // Step over hidden rows and columns.
    while (i > 0 && i < edges.length - 2 && edges[i + 1] === edges[i]) i += d;
    return i;
  };
  const moves: Record<string, () => [number, number]> = {
    ArrowDown: () => [m ? rows - 1 : next(sheet!.y, (e.shiftKey ? r : b.r2) + 1, 1), c],
    ArrowUp: () => [m ? 0 : next(sheet!.y, (e.shiftKey ? r : b.r) - 1, -1), c],
    ArrowRight: () => [r, m ? cols - 1 : next(sheet!.x, (e.shiftKey ? c : b.c2) + 1, 1)],
    ArrowLeft: () => [r, m ? 0 : next(sheet!.x, (e.shiftKey ? c : b.c) - 1, -1)],
    PageDown: () => [r + page, c],
    PageUp: () => [r - page, c],
    Home: () => [m ? 0 : r, 0],
    End: () => [m ? rows - 1 : r, cols - 1],
  };
  const move = moves[e.key];
  if (!move || e.altKey) return;
  select(...move(), e.shiftKey);
  e.preventDefault();
});
document.addEventListener('copy', (e) => {
  if (!sheet || document.activeElement !== view) return;
  const b = box();
  const lines: string[] = [];
  for (let r = b.r; r <= Math.min(b.r2, Math.max(b.r, sheet.used.rows - 1)); r++) {
    const line: string[] = [];
    for (let c = b.c; c <= Math.min(b.c2, Math.max(b.c, sheet.used.cols - 1)); c++) {
      const t = textOf(sheet.data[r]?.[c]);
      line.push(/[\t\n"]/.test(t) && (b.r !== b.r2 || b.c !== b.c2) ? `"${t.replace(/"/g, '""')}"` : t);
    }
    lines.push(line.join('\t'));
  }
  e.clipboardData?.setData('text/plain', lines.join('\n'));
  e.preventDefault();
});

// ---------- sheets, zoom, find ----------
function showSheet(name: string, keep = false) {
  sheet = openSheet(name);
  state.sheet = name;
  vscode.setState(state);
  for (const t of $('tabs').children) t.setAttribute('aria-selected', String((t as HTMLElement).dataset.name === name));
  $('tabs').querySelector('[aria-selected=true]')?.scrollIntoView({ block: 'nearest', inline: 'nearest' });
  if (!keep) {
    sel = { r: 0, c: 0, r2: 0, c2: 0 };
    draw(); // sets the size, so the scroll position below is valid
    view.scrollTo(0, 0);
  }
  describe();
  redraw();
  const chart = (book!.Sheets[name] as { '!type'?: string } | undefined)?.['!type'] === 'chart';
  $('msg').textContent = chart ? 'This sheet is a chart, which can’t be shown here.' : '';
  $('msg').hidden = !chart;
}
function setZoom(z: number) {
  const next = Math.max(0.5, Math.min(3, Math.round(z * 10) / 10));
  const ratio = next / state.zoom;
  state.zoom = next;
  vscode.setState(state);
  $('zoom').textContent = `${Math.round(next * 100)}%`;
  if (!sheet) return;
  const to = [view.scrollLeft * ratio, view.scrollTop * ratio];
  draw();
  view.scrollTo(to[0], to[1]);
  redraw();
}

let hits: { sheet: string; r: number; c: number }[] = [];
let hitAt = -1;
const MAX_HITS = 10_000;
function find() {
  const q = query.value.toLowerCase();
  hits = [];
  hitAt = -1;
  if (q && book) {
    for (const name of visibleSheets()) {
      const data = ((book.Sheets[name] as { '!data'?: Rows })['!data'] ?? []) as Rows;
      for (let r = 0; r < data.length && hits.length < MAX_HITS; r++) {
        const row = data[r];
        if (row) for (let c = 0; c < row.length; c++) if (textOf(row[c]).toLowerCase().includes(q)) hits.push({ sheet: name, r, c });
      }
    }
    // Start from this sheet, at or after the selected cell.
    const from = hits.findIndex((h) => h.sheet === sheet!.name && (h.r > sel.r || (h.r === sel.r && h.c >= sel.c)));
    if (hits.length) goHit(from < 0 ? Math.max(0, hits.findIndex((h) => h.sheet === sheet!.name)) : from);
  }
  if (!hits.length) $('hits').textContent = q ? 'No results' : '';
}
function goHit(i: number) {
  if (!hits.length) return;
  hitAt = (i + hits.length) % hits.length;
  const h = hits[hitAt];
  if (h.sheet !== sheet!.name) showSheet(h.sheet);
  select(h.r, h.c);
  $('hits').textContent = `${hitAt + 1} of ${hits.length}${hits.length >= MAX_HITS ? '+' : ''}`;
}
function openFind() {
  $('find').hidden = false;
  query.focus();
  query.select();
}
function closeFind() {
  $('find').hidden = true;
  view.focus();
}
let typing = 0;
query.oninput = () => {
  clearTimeout(typing);
  typing = window.setTimeout(find, 180);
};
query.onkeydown = (e) => {
  if (e.key === 'Enter') goHit(hitAt + (e.shiftKey ? -1 : 1));
};
window.addEventListener('keydown', (e) => {
  if (e.key === 'Escape' && !$('find').hidden) closeFind();
});
const commands: Record<string, () => void> = {
  zoomIn: () => setZoom(state.zoom + 0.1),
  zoomOut: () => setZoom(state.zoom - 0.1),
  fitWidth: () => setZoom(1),
  find: openFind,
};
$('in').onclick = commands.zoomIn;
$('out').onclick = commands.zoomOut;
$('zoom').onclick = commands.fitWidth;
$('search').onclick = () => ($('find').hidden ? openFind() : closeFind());
$('fnext').onclick = () => goHit(hitAt + 1);
$('fprev').onclick = () => goHit(hitAt - 1);
$('fclose').onclick = closeFind;
$('ext').onclick = () => vscode.postMessage({ type: 'openExternal' });
view.addEventListener('scroll', redraw);
new ResizeObserver(redraw).observe(view);

// ---------- loading ----------
const visibleSheets = () => book!.SheetNames.filter((_, i) => !book!.Workbook?.Sheets?.[i]?.Hidden);
function fail(text: string) {
  const b = document.createElement('button');
  b.className = 'primary';
  b.textContent = 'Open in default app';
  b.onclick = () => vscode.postMessage({ type: 'openExternal' });
  $('msg').replaceChildren(text, b);
  $('msg').hidden = false;
}
async function load(bytes: Uint8Array, reload: boolean) {
  try {
    const next = await read(bytes);
    if (!next.SheetNames.length) throw new Error('it has no sheets.');
    extrasOf = readExtras(next);
    book = next;
    (next as { files?: unknown }).files = undefined; // readExtras keeps what it needs
    opened = new Map();
    const names = visibleSheets();
    $('tabs').replaceChildren(
      ...names.map((name) => {
        const t = document.createElement('button');
        t.role = 'tab';
        t.textContent = t.dataset.name = name;
        t.onclick = () => showSheet(name);
        return t;
      }),
    );
    $('tabs').hidden = isCsv;
    const same = !!sheet && names.includes(sheet.name);
    showSheet(same ? sheet!.name : state.sheet && names.includes(state.sheet) ? state.sheet : names[0], same);
    if (!$('find').hidden && query.value) find();
    if (!reload) view.focus();
  } catch (e) {
    console.error(e);
    if (reload && sheet) return; // a half-written file must not wipe a good view
    const text = e instanceof Error ? e.message : String(e);
    fail(/password/i.test(text) ? 'This file is password protected, which this viewer can’t open.' : `Could not open this file: ${text}`);
  }
}
let queue: Promise<void> = Promise.resolve();
window.addEventListener('message', (e: MessageEvent) => {
  const m = e.data;
  if (m.type === 'data') queue = queue.then(() => load(m.bytes, m.reload));
  else if (m.type === 'error') fail(`Could not open this file: ${m.message}`);
  else if (m.type === 'command') commands[m.name]?.();
});
$('zoom').textContent = `${Math.round(state.zoom * 100)}%`;
vscode.postMessage({ type: 'ready' });
