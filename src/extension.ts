import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import * as path from 'node:path';
import { cleanUp, markdownToPdf } from './markdown';

type Kind = 'pdf' | 'slides' | 'markdown' | 'sheet' | 'csv';
const VIEW: Record<Kind, string> = {
  pdf: 'slidePdfViewer.pdf',
  slides: 'slidePdfViewer.slides',
  markdown: 'slidePdfViewer.markdown',
  sheet: 'slidePdfViewer.sheet',
  csv: 'slidePdfViewer.csv',
};

let active: { panel: vscode.WebviewPanel; uri: vscode.Uri } | undefined;

export function activate(ctx: vscode.ExtensionContext) {
  for (const kind of Object.keys(VIEW) as Kind[]) {
    ctx.subscriptions.push(
      vscode.window.registerCustomEditorProvider(VIEW[kind], new Provider(ctx, kind), {
        webviewOptions: { retainContextWhenHidden: true },
        supportsMultipleEditorsPerDocument: true,
      }),
    );
  }
  for (const name of ['zoomIn', 'zoomOut', 'fitWidth', 'find', 'present']) {
    ctx.subscriptions.push(
      vscode.commands.registerCommand(`slidePdfViewer.${name}`, () =>
        active?.panel.webview.postMessage({ type: 'command', name }),
      ),
    );
  }
  ctx.subscriptions.push(
    vscode.commands.registerCommand('slidePdfViewer.openExternal', () => {
      if (active) void vscode.env.openExternal(active.uri);
    }),
    vscode.commands.registerCommand('slidePdfViewer.markdownPreview', (uri?: vscode.Uri) => {
      const target = markdownTarget(uri);
      if (target) {
        void vscode.commands.executeCommand('vscode.openWith', target, VIEW.markdown, {
          viewColumn: vscode.ViewColumn.Beside,
          preserveFocus: true,
        });
      }
    }),
    vscode.commands.registerCommand('slidePdfViewer.markdownSave', (uri?: vscode.Uri) => {
      const target = markdownTarget(uri);
      if (target) return saveAsPdf(target);
    }),
  );
}

export const deactivate = cleanUp;

/** The file that was clicked, or the one in the active tab. */
function markdownTarget(clicked?: vscode.Uri) {
  const uri = clicked ?? active?.uri ?? vscode.window.activeTextEditor?.document.uri;
  if (uri?.scheme === 'file' && /\.(md|markdown)$/i.test(uri.path)) return uri;
  void vscode.window.showInformationMessage('Save this as a .md file first, then make the PDF.');
}

async function saveAsPdf(uri: vscode.Uri) {
  const target = await vscode.window.showSaveDialog({
    defaultUri: uri.with({ path: uri.path.replace(/\.[^.]+$/, '.pdf') }),
    filters: { PDF: ['pdf'] },
  });
  if (!target) return;
  try {
    await vscode.window.withProgress({ location: vscode.ProgressLocation.Notification, title: 'Making the PDF…' }, async () =>
      vscode.workspace.fs.writeFile(target, await markdownToPdf(uri)),
    );
  } catch (e) {
    return void vscode.window.showErrorMessage(`Could not make the PDF: ${text(e)}`);
  }
  const pick = await vscode.window.showInformationMessage(`Saved ${path.basename(target.fsPath)}`, 'Open');
  if (pick) void vscode.commands.executeCommand('vscode.openWith', target, VIEW.pdf);
}

const text = (e: unknown) => (e instanceof Error ? e.message : String(e));

class Provider implements vscode.CustomReadonlyEditorProvider {
  constructor(private ctx: vscode.ExtensionContext, private kind: Kind) {}

  openCustomDocument(uri: vscode.Uri): vscode.CustomDocument {
    return { uri, dispose() {} };
  }

  resolveCustomEditor(doc: vscode.CustomDocument, panel: vscode.WebviewPanel) {
    const { uri } = doc;
    const web = panel.webview;
    const disposables: vscode.Disposable[] = [];
    web.options = { enableScripts: true, localResourceRoots: [vscode.Uri.joinPath(this.ctx.extensionUri, 'dist')] };

    const track = () => {
      if (panel.active) active = { panel, uri };
      else if (active?.panel === panel) active = undefined;
    };
    track();
    disposables.push(panel.onDidChangeViewState(track));

    let shown = false;
    let status: vscode.Disposable | undefined;
    const send = async (reload: boolean) => {
      try {
        const data = this.kind === 'markdown' ? await markdownToPdf(uri) : await vscode.workspace.fs.readFile(uri);
        if (reload && data.byteLength === 0) return; // still being written
        // Copy: readFile may return a view into a larger pooled buffer.
        void web.postMessage({ type: 'data', reload: reload && shown, bytes: new Uint8Array(data) });
        shown = true;
        status?.dispose();
      } catch (e) {
        // On reload the file may be briefly missing (LaTeX rebuilds); keep the old view.
        if (!shown) void web.postMessage({ type: 'error', message: text(e) });
        else if (this.kind === 'markdown') {
          status?.dispose();
          status = vscode.window.setStatusBarMessage(`$(warning) PDF preview not updated: ${text(e)}`);
        }
      }
    };
    // Never more than one run and one follow-up, however fast someone types.
    let running = false;
    let again = false;
    const refresh = async () => {
      if (running) return void (again = true);
      running = true;
      do {
        again = false;
        await send(true);
      } while (again);
      running = false;
    };

    let timer: NodeJS.Timeout | undefined;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void refresh(), 400);
    };
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.joinPath(uri, '..'), escapeGlob(path.posix.basename(uri.path))),
    );
    disposables.push(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed));
    if (this.kind === 'markdown') {
      disposables.push(
        vscode.workspace.onDidChangeTextDocument((e) => {
          if (e.contentChanges.length && e.document.uri.toString() === uri.toString()) changed();
        }),
        vscode.workspace.onDidChangeConfiguration((e) => {
          if (e.affectsConfiguration('slidePdfViewer.markdown', uri)) changed();
        }),
      );
    }

    // One after the other, so a quick Esc cannot overtake the start.
    let layout: Promise<void> = Promise.resolve();
    let maximized = false;
    const run = (command: string) => vscode.commands.executeCommand(command);
    const startPresenting = async () => {
      // With several editors side by side, another one may have the keyboard: take it, and use the whole window.
      panel.reveal(panel.viewColumn);
      await run('workbench.action.toggleZenMode');
      // Zen Mode centres the editor with wide margins by default; slides need the full width.
      if (vscode.workspace.getConfiguration('zenMode').get('centerLayout')) await run('workbench.action.toggleCenteredLayout');
      maximized = vscode.window.tabGroups.all.length > 1;
      if (maximized) await run('workbench.action.toggleMaximizeEditorGroup');
      panel.reveal(panel.viewColumn);
      void web.postMessage({ type: 'command', name: 'focusShow' });
    };
    const stopPresenting = async () => {
      if (maximized) await run('workbench.action.toggleMaximizeEditorGroup');
      maximized = false;
      await run('workbench.action.exitZenMode');
    };
    disposables.push(
      web.onDidReceiveMessage(async (m: { type: string; wrong?: boolean }) => {
        switch (m.type) {
          case 'ready':
            shown = false;
            return send(false);
          case 'save':
            return saveAsPdf(uri);
          case 'openExternal':
            return void vscode.env.openExternal(uri);
          case 'presentStart':
            return void (layout = layout.then(startPresenting));
          case 'presentEnd':
            return void (layout = layout.then(stopPresenting));
          case 'password': {
            const password = await vscode.window.showInputBox({
              password: true,
              ignoreFocusOut: true,
              prompt: m.wrong ? 'Wrong password. Try again.' : `${path.posix.basename(uri.path)} is password protected`,
            });
            return void web.postMessage({ type: 'password', password });
          }
        }
      }),
    );

    panel.onDidDispose(() => {
      clearTimeout(timer);
      status?.dispose();
      if (active?.panel === panel) active = undefined;
      disposables.forEach((d) => d.dispose());
    });

    web.html = this.html(web, uri);
  }

  private html(web: vscode.Webview, uri: vscode.Uri) {
    const dist = web.asWebviewUri(vscode.Uri.joinPath(this.ctx.extensionUri, 'dist')).toString();
    const nonce = randomBytes(16).toString('hex');
    const legacy = /\.ppt$/i.test(uri.path);
    const csp = [
      `default-src 'none'`,
      `script-src 'nonce-${nonce}' ${web.cspSource} blob: 'wasm-unsafe-eval'`,
      `style-src ${web.cspSource} 'unsafe-inline'`,
      `img-src ${web.cspSource} data: blob:`,
      `font-src ${web.cspSource} data: blob:`,
      `media-src blob: data:`,
      `worker-src blob:`,
      `connect-src ${web.cspSource} blob: data:`,
    ].join('; ');
    return /* html */ `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="${csp}">
${this.kind === 'pdf' || this.kind === 'markdown' ? `<link rel="stylesheet" href="${dist}/pdfjs/pdf_viewer.css">` : ''}
<link rel="stylesheet" href="${dist}/style.css">
</head>
<body data-kind="${this.kind === 'markdown' ? 'pdf' : this.kind}" data-markdown="${this.kind === 'markdown'}" data-legacy="${legacy}" data-dist="${dist}">
<script type="module" nonce="${nonce}" src="${dist}/webview/${this.kind === 'sheet' || this.kind === 'csv' ? 'sheet' : 'main'}.js"></script>
</body>
</html>`;
  }
}

/** File names may contain glob characters such as [ ] or { }. */
function escapeGlob(name: string) {
  return name.replace(/[[\]{}*?]/g, (c) => `[${c}]`);
}
