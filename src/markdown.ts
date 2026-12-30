import * as vscode from 'vscode';
import { execFile } from 'node:child_process';
import { existsSync } from 'node:fs';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';

let workDir: Promise<string> | undefined;
let queue: Promise<unknown> = Promise.resolve();
let count = 0;

/** Markdown (with unsaved edits) -> VS Code's own Markdown renderer -> print in a hidden browser. */
export async function markdownToPdf(uri: vscode.Uri): Promise<Uint8Array> {
  const browser = findBrowser();
  const doc = await vscode.workspace.openTextDocument(uri);
  const body = await vscode.commands.executeCommand<string>('markdown.api.render', doc);
  const page = html(uri, body);
  // One at a time: the runs share a browser profile.
  const job = queue.then(() => print(browser, page));
  queue = job.catch(() => {});
  return job;
}

export async function cleanUp() {
  if (workDir) await fs.rm(await workDir, { recursive: true, force: true, maxRetries: 3 });
}

async function print(browser: string, page: string): Promise<Uint8Array> {
  const dir = await (workDir ??= fs.mkdtemp(path.join(os.tmpdir(), 'ppt-pdf-viewer-')));
  const name = path.join(dir, String(++count));
  const input = `${name}.html`;
  const output = `${name}.pdf`;
  await fs.writeFile(input, page);
  const args = [
    '--headless=new',
    `--user-data-dir=${path.join(dir, 'profile')}`,
    '--no-first-run',
    '--no-default-browser-check',
    '--disable-extensions',
    '--disable-sync',
    '--disable-background-networking',
    '--disable-component-update',
    '--disable-gpu',
    '--use-mock-keychain',
    '--password-store=basic',
    '--no-pdf-header-footer',
    '--generate-pdf-document-outline',
    `--print-to-pdf=${output}`,
    pathToFileURL(input).href,
  ];
  try {
    await new Promise<void>((resolve, reject) =>
      execFile(browser, args, { timeout: 30_000, killSignal: 'SIGKILL', maxBuffer: 1 << 24 }, (error) => {
        if (existsSync(output)) resolve();
        else if (error?.killed) reject(new Error('making the PDF took more than 30 seconds.'));
        else reject(new Error(`${path.basename(browser)} did not make a PDF${error?.code ? ` (code ${error.code})` : ''}.`));
      }),
    );
    return await fs.readFile(output);
  } finally {
    await Promise.all([input, output].map((f) => fs.rm(f, { force: true })));
  }
}

function findBrowser(): string {
  const chosen = vscode.workspace.getConfiguration('slidePdfViewer').get<string>('markdown.browserPath')?.trim();
  if (chosen) {
    if (existsSync(chosen)) return chosen;
    throw new Error(`the browser set in "slidePdfViewer.markdown.browserPath" was not found: ${chosen}`);
  }
  const { env, platform } = process;
  let found: string[];
  if (platform === 'darwin') {
    found = ['Google Chrome', 'Microsoft Edge', 'Chromium', 'Brave Browser'].flatMap((n) =>
      ['/Applications', path.join(os.homedir(), 'Applications')].map((d) => `${d}/${n}.app/Contents/MacOS/${n}`),
    );
  } else if (platform === 'win32') {
    const roots = [env.PROGRAMFILES, env['PROGRAMFILES(X86)'], env.LOCALAPPDATA].filter((r): r is string => !!r);
    found = ['Google\\Chrome\\Application\\chrome.exe', 'Microsoft\\Edge\\Application\\msedge.exe', 'BraveSoftware\\Brave-Browser\\Application\\brave.exe'].flatMap(
      (p) => roots.map((r) => path.join(r, p)),
    );
  } else {
    found = ['google-chrome', 'google-chrome-stable', 'chromium', 'chromium-browser', 'microsoft-edge', 'brave-browser'].flatMap((n) =>
      (env.PATH ?? '').split(':').map((d) => path.join(d, n)),
    );
  }
  const browser = found.find((f) => existsSync(f));
  if (!browser) {
    throw new Error('Markdown to PDF needs Chrome, Edge, Chromium or Brave. Install one, or set "slidePdfViewer.markdown.browserPath".');
  }
  return browser;
}

function html(uri: vscode.Uri, body: string) {
  const size = vscode.workspace.getConfiguration('slidePdfViewer', uri).get<string>('markdown.pageSize') === 'Letter' ? 'letter' : 'A4';
  const math = vscode.extensions.getExtension('vscode.markdown-math');
  const katex = math && vscode.Uri.joinPath(math.extensionUri, 'notebook-out', 'katex.min.css');
  // No scripts run and nothing but pictures is fetched, whatever HTML the Markdown contains.
  const csp = `default-src 'none'; img-src file: data: https: http:; style-src file: 'unsafe-inline'; font-src file: data:; base-uri 'none'; form-action 'none'`;
  return `<!DOCTYPE html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
<title>${escapeHtml(path.basename(uri.fsPath).replace(/\.[^.]+$/, ''))}</title>
${katex ? `<link rel="stylesheet" href="${pathToFileURL(katex.fsPath).href}">` : ''}
<style>@page { size: ${size}; margin: 20mm 18mm; @bottom-center { content: counter(page) " / " counter(pages); font: 9pt system-ui, sans-serif; color: #777; } }
${CSS}</style>
</head>
<body>
${fixLinks(uri, body)}
</body>
</html>`;
}

/** The page is printed from a temporary folder, so paths relative to the .md need care. */
function fixLinks(uri: vscode.Uri, body: string) {
  const ids = new Set(Array.from(body.matchAll(/\s(?:id|name)=(["'])(.*?)\1/gi), (m) => unescapeHtml(m[2])));
  return body
    .replace(/<meta\b/gi, '&lt;meta')
    .replace(/(<li\b[^>]*>\s*(?:<p\b[^>]*>)?)\[([ xX])\](?=\s)/g, (_, start, mark) => `${start}<input type="checkbox" disabled${mark === ' ' ? '' : ' checked'}>`)
    .replace(/(<img\b[^>]*?\ssrc=)(["'])(.*?)\2/gi, (_, start, quote, src) => `${start}${quote}${escapeHtml(resolveImage(uri, unescapeHtml(src)))}${quote}`)
    .replace(/(<a\b[^>]*?)\shref=(["'])(.*?)\2/gi, (all, start, _quote, href) => {
      const target = unescapeHtml(href);
      const works = target.startsWith('#') ? ids.has(decode(target.slice(1))) : /^(https?|mailto):/i.test(target);
      // Links to local files would put this computer's folder names in the PDF, so only the text stays.
      return works ? all : start;
    });
}

function resolveImage(uri: vscode.Uri, src: string) {
  if (/^(https?|data|file):/i.test(src)) return src;
  const file = decode(src.replace(/[?#].*$/, ''));
  if (/^[a-z]:[\\/]/i.test(file)) return pathToFileURL(file).href;
  const root = vscode.workspace.getWorkspaceFolder(uri)?.uri.fsPath;
  const here = path.dirname(uri.fsPath);
  // As in VS Code's preview, "/x.png" starts at the workspace folder.
  if (file.startsWith('/')) return pathToFileURL(root && existsSync(path.join(root, file)) ? path.join(root, file) : file).href;
  return pathToFileURL(path.join(here, file)).href;
}

function decode(s: string) {
  try {
    return decodeURIComponent(s);
  } catch {
    return s;
  }
}
const escapeHtml = (s: string) => s.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`);
const unescapeHtml = (s: string) =>
  s.replace(/&(?:#(\d+)|(amp|lt|gt|quot));/g, (_, n, name) => (n ? String.fromCodePoint(+n) : { amp: '&', lt: '<', gt: '>', quot: '"' }[name as string]!));

const CSS = `
* { box-sizing: border-box; }
body { margin: 0; font: 11pt/1.55 -apple-system, "Segoe UI", system-ui, "Noto Sans", sans-serif; color: #1f2328; overflow-wrap: break-word; -webkit-print-color-adjust: exact; }
h1, h2, h3, h4, h5, h6 { line-height: 1.25; margin: 1.4em 0 0.6em; break-after: avoid; }
h1 { font-size: 20pt; } h2 { font-size: 15.5pt; } h3 { font-size: 13pt; } h4, h5, h6 { font-size: 11pt; }
h1, h2 { padding-bottom: 0.25em; border-bottom: 1px solid #d8dee4; }
body > :first-child { margin-top: 0; }
p, ul, ol, blockquote, table, pre { margin: 0 0 0.9em; }
p, li { orphans: 2; widows: 2; }
ul, ol { padding-left: 1.8em; } li > ul, li > ol { margin-bottom: 0; } li + li { margin-top: 0.2em; }
li:has(> input[type="checkbox"], > p:first-child > input[type="checkbox"]) { list-style: none; } li input[type="checkbox"] { margin: 0 0.2em 0 -1.4em; }
a { color: #0969da; text-decoration: none; } a:not([href]) { color: inherit; }
blockquote { padding: 0 1em; color: #59636e; border-left: 3px solid #d0d7de; }
img, svg { max-width: 100%; } img { break-inside: avoid; max-height: 245mm; object-fit: contain; }
hr { border: 0; border-top: 1px solid #d0d7de; margin: 1.6em 0; }
code { font: 0.88em ui-monospace, Menlo, Consolas, "DejaVu Sans Mono", monospace; background: #f1f3f5; padding: 0.15em 0.35em; border-radius: 4px; }
pre { background: #f6f8fa; border: 1px solid #e4e8ec; border-radius: 6px; padding: 0.8em 1em; white-space: pre-wrap; box-decoration-break: clone; }
pre code { background: none; padding: 0; font-size: 9pt; line-height: 1.45; }
table { border-collapse: collapse; font-size: 10pt; } thead { display: table-header-group; } tr { break-inside: avoid; }
th, td { border: 1px solid #d0d7de; padding: 0.35em 0.7em; vertical-align: top; } th { background: #f6f8fa; }
.katex-display { break-inside: avoid; }
.hljs-comment, .hljs-quote { color: #59636e; font-style: italic; }
.hljs-keyword, .hljs-selector-tag, .hljs-meta, .hljs-doctag, .hljs-deletion { color: #cf222e; }
.hljs-string, .hljs-regexp, .hljs-link { color: #0a3069; }
.hljs-number, .hljs-literal, .hljs-attr, .hljs-attribute, .hljs-variable, .hljs-template-variable, .hljs-symbol, .hljs-bullet { color: #0550ae; }
.hljs-title, .hljs-section, .hljs-function .hljs-title { color: #8250df; }
.hljs-built_in, .hljs-type, .hljs-class .hljs-title { color: #953800; }
.hljs-name, .hljs-addition { color: #116329; }
.hljs-emphasis { font-style: italic; } .hljs-strong { font-weight: 600; }
`;
