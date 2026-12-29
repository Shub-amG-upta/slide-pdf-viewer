export type Fit = 'width' | 'page';

export interface EngineEvents {
  page(index: number): void;
  zoom(label: string): void;
  matches(current: number, total: number): void;
}

/** What the shared toolbar, sidebar and present mode need from a document type. Pages are 0-based. */
export interface Engine {
  readonly count: number;
  readonly current: number;
  /** width / height of a page, used to size thumbnails before they are drawn. */
  readonly aspect: number;
  /** Throws without touching the current view when the bytes cannot be read. */
  load(bytes: Uint8Array): Promise<void>;
  goTo(index: number): void;
  zoomBy(direction: 1 | -1): void;
  fit(mode: Fit): void;
  find(query: string, step: 0 | 1 | -1): void;
  clearFind(): void;
  /** Draws one page into `host` at `width` CSS pixels. Returns a cleanup function. */
  draw(index: number, host: HTMLElement, width: number): Promise<() => void>;
  /** width / height of one page, which can differ between PDF pages. */
  aspectOf(index: number): Promise<number>;
}
