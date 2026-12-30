import type { WorkBook } from 'xlsx';

/** The free SheetJS build reads values and number formats but not fonts and alignment, so those come from the file's XML. */
export interface CellStyle {
  css: string;
  align?: string;
  wrap?: boolean;
  filled?: boolean;
}
export interface SheetExtras {
  /** key(row, col) -> style */
  styles: Map<number, CellStyle>;
  frozenRows: number;
  frozenCols: number;
}
export const key = (r: number, c: number) => r * 16384 + c;

// Excel's fixed palette, entries 8 to 63.
const INDEXED =
  '000000ffffffff000000ff000000ffffff00ff00ff00ffff800000008000000080808000800080008080c0c0c08080809999ff993366ffffccccffff660066ff80800066ccccccff000080ff00ffffff0000ffff800080800000008080' +
  '0000ff00ccffccffffccffccffff9999ccffff99cccc99ffffcc993366ff33cccc99cc00ffcc00ff9900ff6600666699969696003366339966003300333300993300993366333399333333';

export function readExtras(book: WorkBook): (sheetIndex: number) => SheetExtras {
  const none: SheetExtras = { styles: new Map(), frozenRows: 0, frozenCols: 0 };
  const files = (book as unknown as { files?: Record<string, { content?: ArrayLike<number> }> }).files;
  const raw = (path: string) => {
    const content = files?.[path.replace(/^\//, '')]?.content;
    return content ? new TextDecoder().decode(content instanceof Uint8Array ? content : Uint8Array.from(content)) : '';
  };
  const xml = (path: string) => new DOMParser().parseFromString(raw(path) || '<x/>', 'application/xml');
  const kids = (parent: Element | undefined, name: string) => Array.from(parent?.children ?? []).filter((e) => e.localName === name);
  const first = (doc: Document | Element, name: string) => doc.getElementsByTagNameNS('*', name)[0] as Element | undefined;
  if (!raw('xl/workbook.xml')) return () => none;

  const scheme = Array.from(first(xml('xl/theme/theme1.xml'), 'clrScheme')?.children ?? []).map((e) => {
    const c = e.firstElementChild;
    return c?.getAttribute('lastClr') ?? c?.getAttribute('val') ?? '000000';
  });
  // The file lists dark before light, the numbering is the other way round.
  const theme = [1, 0, 3, 2, 4, 5, 6, 7, 8, 9, 10, 11].map((i) => scheme[i]);
  const color = (e: Element | undefined): string | undefined => {
    if (!e) return;
    const rgb = e.getAttribute('rgb');
    const themed = e.getAttribute('theme');
    const indexed = e.getAttribute('indexed');
    let hex: string | undefined;
    if (rgb) hex = rgb.slice(-6);
    else if (themed) hex = theme[+themed];
    else if (indexed && +indexed < 64) hex = INDEXED.substr((+indexed < 8 ? +indexed : +indexed - 8) * 6, 6);
    if (!hex || !/^[0-9a-f]{6}$/i.test(hex)) return;
    const tint = Number(e.getAttribute('tint') ?? 0);
    const part = (i: number) => {
      const v = parseInt(hex!.substr(i, 2), 16);
      return Math.round(tint < 0 ? v * (1 + tint) : v + (255 - v) * tint);
    };
    return `rgb(${part(0)},${part(2)},${part(4)})`;
  };

  const sheet = xml('xl/styles.xml');
  const fonts = kids(first(sheet, 'fonts'), 'font').map((f) => {
    const on = (name: string) => kids(f, name).some((e) => !['0', 'false', 'none'].includes(e.getAttribute('val') ?? ''));
    const size = Number(kids(f, 'sz')[0]?.getAttribute('val') ?? 11);
    const ink = color(kids(f, 'color')[0]);
    const lines = [on('u') && 'underline', on('strike') && 'line-through'].filter(Boolean).join(' ');
    return (
      (on('b') ? 'font-weight:700;' : '') + (on('i') ? 'font-style:italic;' : '') + (lines ? `text-decoration:${lines};` : '') +
      (size !== 11 ? `font-size:${size / 11}em;` : '') + (ink ? `color:${ink};` : '')
    );
  });
  const fills = kids(first(sheet, 'fills'), 'fill').map((f) => {
    const pattern = kids(f, 'patternFill')[0];
    return pattern?.getAttribute('patternType') === 'solid' ? color(kids(pattern, 'fgColor')[0]) : undefined;
  });
  const formats = kids(first(sheet, 'cellXfs'), 'xf').map((xf): CellStyle => {
    const fill = fills[Number(xf.getAttribute('fillId') ?? 0)];
    const place = kids(xf, 'alignment')[0];
    const across = place?.getAttribute('horizontal') ?? '';
    const down = place?.getAttribute('vertical');
    return {
      css: (fonts[Number(xf.getAttribute('fontId') ?? 0)] ?? '') + (fill ? `background:${fill};` : '') + (down === 'top' ? 'align-items:flex-start;' : down === 'center' ? 'align-items:center;' : ''),
      align: ({ left: 'left', right: 'right', center: 'center', centerContinuous: 'center', justify: 'left' } as Record<string, string>)[across],
      wrap: ['1', 'true'].includes(place?.getAttribute('wrapText') ?? ''),
      filled: !!fill,
    };
  });

  const targets = new Map(Array.from(xml('xl/_rels/workbook.xml.rels').documentElement.children).map((r) => [r.getAttribute('Id'), r.getAttribute('Target') ?? '']));
  const paths = Array.from(xml('xl/workbook.xml').getElementsByTagNameNS('*', 'sheet')).map((s) => {
    const id = Array.from(s.attributes).find((a) => a.localName === 'id')?.value ?? '';
    const target = targets.get(id) ?? '';
    return target.startsWith('/') ? target : `xl/${target}`;
  });

  return (index) => {
    const text = raw(paths[index] ?? '');
    const styles: SheetExtras['styles'] = new Map();
    for (const [, attrs] of text.matchAll(/<(?:\w+:)?c\s([^>]*)>/g)) {
      const at = /\br="([A-Z]+)(\d+)"/.exec(attrs);
      const style = formats[Number(/\bs="(\d+)"/.exec(attrs)?.[1] ?? 0)];
      if (!at || !style) continue;
      let col = 0;
      for (const ch of at[1]) col = col * 26 + ch.charCodeAt(0) - 64;
      styles.set(key(+at[2] - 1, col - 1), style);
    }
    const pane = /<(?:\w+:)?pane\s([^>]*)>/.exec(text)?.[1] ?? '';
    const frozen = /state="frozen/.test(pane);
    const split = (name: string) => (frozen ? Math.floor(Number(new RegExp(`${name}="([\\d.]+)"`).exec(pane)?.[1] ?? 0)) : 0);
    return { styles, frozenRows: split('ySplit'), frozenCols: split('xSplit') };
  };
}
