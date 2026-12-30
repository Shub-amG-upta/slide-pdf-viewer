import { build } from 'esbuild';
import { cpSync, mkdirSync, rmSync } from 'node:fs';

rmSync('dist', { recursive: true, force: true });
const common = { bundle: true, minify: true, logLevel: 'info', legalComments: 'none' };

await Promise.all([
  build({ ...common, entryPoints: ['src/extension.ts'], outfile: 'dist/extension.js', platform: 'node', format: 'cjs', target: 'node20', external: ['vscode'] }),
  // Split so a PDF tab never loads the slide engine, and the other way round.
  build({ ...common, entryPoints: { main: 'src/webview/main.ts', sheet: 'src/webview/sheet.ts' }, outdir: 'dist/webview', platform: 'browser', format: 'esm', splitting: true, target: 'chrome122', define: { 'process.env.NODE_ENV': '"production"' } }),
]);

const pdf = 'node_modules/pdfjs-dist';
mkdirSync('dist/pdfjs', { recursive: true });
for (const d of ['cmaps', 'standard_fonts', 'wasm', 'iccs']) cpSync(`${pdf}/${d}`, `dist/pdfjs/${d}`, { recursive: true });
cpSync(`${pdf}/web/images`, 'dist/pdfjs/images', { recursive: true });
for (const f of ['pdf.min.mjs', 'pdf.worker.min.mjs']) cpSync(`${pdf}/build/${f}`, `dist/pdfjs/${f}`);
cpSync(`${pdf}/web/pdf_viewer.css`, 'dist/pdfjs/pdf_viewer.css');
cpSync('media/style.css', 'dist/style.css');
mkdirSync('dist/licenses', { recursive: true });
cpSync(`${pdf}/LICENSE`, 'dist/licenses/pdfjs-dist.txt');
cpSync('node_modules/xlsx/LICENSE', 'dist/licenses/sheetjs.txt');
cpSync('node_modules/@aiden0z/pptx-renderer/LICENSE', 'dist/licenses/pptx-renderer.txt');
cpSync('node_modules/@aiden0z/pptx-renderer/THIRD_PARTY_NOTICES.md', 'dist/licenses/pptx-renderer-third-party.md');
