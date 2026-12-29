import { PptxViewer, buildPresentation, parseZipLazyMedia, type TextSearchResult } from '@aiden0z/pptx-renderer';
import type { Engine, EngineEvents, Fit } from './engine';

const MB = 1024 * 1024;
// Generous enough for decks with embedded video, but still bounded against zip bombs.
const LIMITS = {
  maxEntries: 20000,
  maxEntryUncompressedBytes: 512 * MB,
  maxTotalUncompressedBytes: 1024 * MB,
  maxMediaBytes: 1024 * MB,
  maxConcurrency: 8,
};
const STEPS = [25, 33, 50, 67, 80, 100, 125, 150, 200, 300, 400];

export async function createSlidesEngine(host: HTMLDivElement, dist: string, on: EngineEvents): Promise<Engine> {
  // The padding sits on a wrapper because the renderer sizes slides to the list's full width.
  const pad = document.createElement('div');
  pad.className = 'slidePad';
  const list = document.createElement('div');
  pad.append(list);
  host.append(pad);

  const viewer = new PptxViewer(list, {
    fitMode: 'contain',
    scrollContainer: host,
    externalMedia: 'block',
    pdfjs: { moduleUrl: `${dist}/pdfjs/pdf.min.mjs`, workerUrl: `${dist}/pdfjs/pdf.worker.min.mjs` },
    onSlideError: (i, e) => console.error(`slide ${i + 1}`, e),
    onNodeError: (id, e) => console.warn(`shape ${id}`, e),
  });

  let fit: Fit | undefined = 'width';
  let results: TextSearchResult[] = [];
  let hit = -1;
  let query = '';

  // Our own idea of the current slide: the one nearest the top of the view. The renderer's
  // own tracking moves on early when two slides fit on screen, which made "next" skip one.
  let current = 0;
  let pinnedUntil = 0;
  const setCurrent = (i: number) => {
    current = i;
    on.page(i);
  };
  const jump = async (i: number) => {
    // Slides near the end cannot reach the top, so trust the request and not the scroll position.
    pinnedUntil = performance.now() + 400;
    setCurrent(i);
    await viewer.goToSlide(i, { behavior: 'instant', block: 'start' });
  };
  const track = () => {
    if (performance.now() < pinnedUntil || !viewer.slideCount) return;
    const atEnd = host.scrollTop > 0 && host.scrollTop + host.clientHeight >= host.scrollHeight - 2;
    const slideHeight = (host.scrollHeight - 32) / viewer.slideCount;
    const i = atEnd ? viewer.slideCount - 1 : Math.round((host.scrollTop - 16) / slideHeight);
    const next = Math.max(0, Math.min(viewer.slideCount - 1, i));
    if (next !== current) setCurrent(next);
  };

  const setZoom = async (percent: number) => {
    const keep = current;
    const z = Math.round(Math.min(400, Math.max(10, percent)));
    if (z !== viewer.zoomPercent) {
      await viewer.setZoom(z);
      await jump(keep);
    }
    on.zoom(`${viewer.zoomPercent}%`);
  };
  const applyFit = async () => {
    if (!viewer.slideCount || !fit) return;
    if (fit === 'width') return setZoom(100);
    const fullHeight = list.clientWidth * (viewer.slideHeight / viewer.slideWidth);
    return setZoom(Math.min(100, ((host.clientHeight - 32) / fullHeight) * 100));
  };
  // Slides change height with the window, so keep the same relative scroll position.
  let place = 0;
  let timer = 0;
  host.addEventListener('scroll', () => {
    if (timer) return;
    place = host.scrollTop / host.scrollHeight;
    track();
  });
  new ResizeObserver(() => {
    clearTimeout(timer);
    timer = window.setTimeout(async () => {
      if (fit === 'page') await applyFit();
      host.scrollTop = place * host.scrollHeight;
      timer = 0;
    }, 150);
  }).observe(host);

  const showHit = async () => {
    viewer.clearSearchHighlights();
    on.matches(results.length ? hit + 1 : 0, results.length);
    if (hit < 0) return;
    await viewer.highlightSearchResult(results[hit], {
      borderColor: '#f5a623',
      backgroundColor: 'rgba(245,166,35,.22)',
      borderWidth: 3,
      padding: 4,
      scrollIntoView: { behavior: 'instant', block: 'center' },
    });
  };

  return {
    get count() {
      return viewer.slideCount;
    },
    get current() {
      return current;
    },
    get aspect() {
      return viewer.slideWidth / viewer.slideHeight || 16 / 9;
    },
    async load(bytes) {
      const files = await parseZipLazyMedia(bytes.buffer as ArrayBuffer, LIMITS);
      const model = buildPresentation(files, { lazySlides: true });
      if (!model.slides.length) throw new Error('This presentation has no slides.');
      viewer.load(model);
      results = [];
      hit = -1;
      query = '';
      await viewer.renderList({ windowed: true, initialSlides: 4, batchSize: 4 });
      await applyFit();
      on.zoom(`${viewer.zoomPercent}%`);
    },
    goTo(index) {
      void jump(index);
    },
    zoomBy(direction) {
      fit = undefined;
      const now = viewer.zoomPercent;
      const next = direction > 0 ? STEPS.find((s) => s > now) : [...STEPS].reverse().find((s) => s < now);
      if (next) void setZoom(next);
    },
    fit(mode) {
      fit = mode;
      void applyFit();
    },
    find(text, step) {
      if (text !== query) {
        query = text;
        results = text ? viewer.searchText(text) : [];
        // Start from the slide on screen, not from slide 1.
        const from = results.findIndex((r) => r.slideIndex >= current);
        hit = results.length ? Math.max(0, from) : -1;
      } else if (results.length && step) {
        hit = (hit + step + results.length) % results.length;
      }
      void showHit();
    },
    clearFind() {
      query = '';
      results = [];
      hit = -1;
      viewer.clearSearchHighlights();
    },
    async aspectOf() {
      return viewer.slideWidth / viewer.slideHeight;
    },
    async draw(index, target, width) {
      target.replaceChildren();
      const handle = viewer.renderThumbnailToContainer(index, target, { width });
      await handle?.ready;
      return () => handle?.dispose();
    },
  };
}
