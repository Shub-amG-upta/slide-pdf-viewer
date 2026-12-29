import * as vscode from 'vscode';
import { randomBytes } from 'node:crypto';
import * as path from 'node:path';

type Kind = 'pdf' | 'slides';
const VIEW: Record<Kind, string> = { pdf: 'slidePdfViewer.pdf', slides: 'slidePdfViewer.slides' };

let active: { panel: vscode.WebviewPanel; uri: vscode.Uri } | undefined;

export function activate(ctx: vscode.ExtensionContext) {
  for (const kind of ['pdf', 'slides'] as Kind[]) {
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
  );
}

export function deactivate() {}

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

    const send = async (reload: boolean) => {
      try {
        const data = await vscode.workspace.fs.readFile(uri);
        if (reload && data.byteLength === 0) return; // still being written
        // Copy: readFile may return a view into a larger pooled buffer.
        void web.postMessage({ type: 'data', reload, bytes: new Uint8Array(data) });
      } catch (e) {
        // On reload the file may be briefly missing (LaTeX rebuilds); keep the old view.
        if (!reload) void web.postMessage({ type: 'error', message: e instanceof Error ? e.message : String(e) });
      }
    };

    let timer: NodeJS.Timeout | undefined;
    const changed = () => {
      clearTimeout(timer);
      timer = setTimeout(() => void send(true), 400);
    };
    const watcher = vscode.workspace.createFileSystemWatcher(
      new vscode.RelativePattern(vscode.Uri.joinPath(uri, '..'), escapeGlob(path.posix.basename(uri.path))),
    );
    disposables.push(watcher, watcher.onDidChange(changed), watcher.onDidCreate(changed));

    disposables.push(
      web.onDidReceiveMessage(async (m: { type: string; wrong?: boolean }) => {
        switch (m.type) {
          case 'ready':
            return send(false);
          case 'openExternal':
            return void vscode.env.openExternal(uri);
          case 'presentStart':
            await vscode.commands.executeCommand('workbench.action.toggleZenMode');
            // Zen Mode centres the editor with wide margins by default; slides need the full width.
            if (vscode.workspace.getConfiguration('zenMode').get('centerLayout')) {
              await vscode.commands.executeCommand('workbench.action.toggleCenteredLayout');
            }
            return;
          case 'presentEnd':
            return void vscode.commands.executeCommand('workbench.action.exitZenMode');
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
${this.kind === 'pdf' ? `<link rel="stylesheet" href="${dist}/pdfjs/pdf_viewer.css">` : ''}
<link rel="stylesheet" href="${dist}/style.css">
</head>
<body data-kind="${this.kind}" data-legacy="${legacy}" data-dist="${dist}">
<script type="module" nonce="${nonce}" src="${dist}/webview/main.js"></script>
</body>
</html>`;
  }
}

/** File names may contain glob characters such as [ ] or { }. */
function escapeGlob(name: string) {
  return name.replace(/[[\]{}*?]/g, (c) => `[${c}]`);
}
