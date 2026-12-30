import * as pdfjsLib from 'pdfjs-dist';
import type { PDFDocumentProxy } from 'pdfjs-dist';
import type { Engine, EngineEvents, Fit } from './engine';

type ViewerModule = typeof import('pdfjs-dist/web/pdf_viewer.mjs');

export async function createPdfEngine(
  host: HTMLDivElement,
  dist: string,
  on: EngineEvents,
  askPassword: (wrong: boolean) => Promise<string | undefined>,
): Promise<Engine> {
  // pdf_viewer.mjs reads the library from this global.
  (globalThis as unknown as { pdfjsLib: unknown }).pdfjsLib = pdfjsLib;
  const { EventBus, PDFViewer, PDFLinkService, PDFFindController }: ViewerModule = await import('pdfjs-dist/web/pdf_viewer.mjs');

  // Webview resources are cross-origin, so the worker has to start from a blob.
  const workerCode = await (await fetch(`${dist}/pdfjs/pdf.worker.min.mjs`)).blob();
  pdfjsLib.GlobalWorkerOptions.workerSrc = URL.createObjectURL(new Blob([workerCode], { type: 'text/javascript' }));

  const pages = document.createElement('div');
  pages.className = 'pdfViewer';
  host.append(pages);

  const eventBus = new EventBus();
  const linkService = new PDFLinkService({ eventBus, externalLinkTarget: 2 });
  const findController = new PDFFindController({ eventBus, linkService });
  const viewer = new PDFViewer({
    container: host,
    viewer: pages,
    eventBus,
    linkService,
    findController,
    imageResourcesPath: `${dist}/pdfjs/images/`,
    annotationMode: pdfjsLib.AnnotationMode.ENABLE,
  });
  linkService.setViewer(viewer);

  let doc: PDFDocumentProxy | undefined;
  let aspect = 1 / Math.SQRT2;
  let fit: Fit | undefined = 'width';
  let query = '';

  const applyFit = () => {
    if (doc && fit) viewer.currentScaleValue = fit === 'width' ? 'page-width' : 'page-fit';
  };
  eventBus.on('pagechanging', (e: { pageNumber: number }) => on.page(e.pageNumber - 1));
  eventBus.on('scalechanging', (e: { scale: number }) => on.zoom(`${Math.round(e.scale * 100)}%`));
  const matches = (e: { matchesCount: { current: number; total: number } }) =>
    on.matches(e.matchesCount.current, e.matchesCount.total);
  eventBus.on('updatefindmatchescount', matches);
  eventBus.on('updatefindcontrolstate', matches);
  let frame = 0;
  new ResizeObserver(() => {
    cancelAnimationFrame(frame);
    frame = requestAnimationFrame(applyFit);
  }).observe(host);

  return {
    get count() {
      return doc?.numPages ?? 0;
    },
    get current() {
      return doc ? viewer.currentPageNumber - 1 : 0;
    },
    get aspect() {
      return aspect;
    },
    async load(bytes) {
      const task = pdfjsLib.getDocument({
        data: bytes,
        cMapUrl: `${dist}/pdfjs/cmaps/`,
        cMapPacked: true,
        standardFontDataUrl: `${dist}/pdfjs/standard_fonts/`,
        wasmUrl: `${dist}/pdfjs/wasm/`,
        iccUrl: `${dist}/pdfjs/iccs/`,
        useWorkerFetch: false,
      });
      task.onPassword = (submit: (password: string) => void, reason: number) => {
        void askPassword(reason === pdfjsLib.PasswordResponses.INCORRECT_PASSWORD).then((p) => {
          if (p === undefined) void task.destroy();
          else submit(p);
        });
      };
      const next = await task.promise;
      const first = (await next.getPage(1)).getViewport({ scale: 1 });
      const previous = doc;
      const scale = viewer.currentScale;
      // Remember the exact spot, so a rebuild or an edit does not move the page being read.
      const at = previous ? viewer.currentPageNumber : 0;
      const top = (page: number) => (viewer.getPageView(page - 1) as { div: HTMLElement }).div.offsetTop;
      const offset = previous ? host.scrollTop - top(at) : 0;
      const ready = new Promise<void>((resolve) => eventBus.on('pagesinit', () => resolve(), { once: true }));
      doc = next;
      aspect = first.width / first.height;
      viewer.setDocument(next);
      linkService.setDocument(next);
      await ready;
      if (fit) applyFit();
      else viewer.currentScale = scale;
      if (previous) host.scrollTop = top(Math.min(at, next.numPages)) + offset;
      void previous?.loadingTask.destroy();
    },
    goTo(index) {
      viewer.currentPageNumber = index + 1;
    },
    zoomBy(direction) {
      fit = undefined;
      viewer.updateScale({ steps: direction });
    },
    fit(mode) {
      fit = mode;
      applyFit();
    },
    find(text, step) {
      const again = text === query && step !== 0;
      query = text;
      eventBus.dispatch('find', {
        source: window,
        type: again ? 'again' : '',
        query: text,
        caseSensitive: false,
        entireWord: false,
        highlightAll: true,
        findPrevious: step === -1,
        matchDiacritics: false,
      });
    },
    clearFind() {
      query = '';
      eventBus.dispatch('findbarclose', { source: window });
    },
    async aspectOf(index) {
      const v = (await doc!.getPage(index + 1)).getViewport({ scale: 1 });
      return v.width / v.height;
    },
    async draw(index, target, width) {
      const page = await doc!.getPage(index + 1);
      const scale = (width / page.getViewport({ scale: 1 }).width) * (window.devicePixelRatio || 1);
      const viewport = page.getViewport({ scale });
      const canvas = document.createElement('canvas');
      canvas.width = Math.floor(viewport.width);
      canvas.height = Math.floor(viewport.height);
      canvas.style.width = `${width}px`;
      const job = page.render({ canvas, viewport });
      target.replaceChildren(canvas);
      try {
        await job.promise;
      } catch (e) {
        if (!(e instanceof pdfjsLib.RenderingCancelledException)) throw e;
      }
      return () => {
        job.cancel();
        canvas.remove();
      };
    },
  };
}
