# PPT & PDF Viewer

View PowerPoint, PDF and Excel files inside VS Code, and preview Markdown as a PDF. Everything runs on your machine; no file is uploaded.

- Thumbnails, page navigation, zoom, fit to width or whole page
- Find text in slides and PDFs
- Present mode, full screen (arrow keys or click to move, Esc to leave)
- Reloads by itself when the file changes, for example after a LaTeX build
- Password-protected PDFs
- Excel sheets (`.xlsx`, `.xlsm`, `.xls`, `.xlsb`, `.ods`) with sheet tabs, colours, merged cells, frozen panes, formulas, find and copy
- Markdown shown as PDF pages, updated as you type, and saved as a PDF

## Markdown to PDF

Open a `.md` file and click the PDF icon at the top right, or right-click the file and choose **Preview Markdown as PDF**. The download button in the preview saves the PDF. **Save Markdown as PDF…** in the right-click menu saves it without a preview.

It uses VS Code's own Markdown renderer (tables, maths, coloured code) and prints with Chrome, Edge, Chromium or Brave, which must be installed. The browser runs hidden, with a separate temporary profile. Pictures linked from the web are downloaded; scripts in the Markdown never run.

| Setting | Meaning |
|---|---|
| `slidePdfViewer.markdown.pageSize` | `A4` (default) or `Letter` |
| `slidePdfViewer.markdown.browserPath` | Browser to use, if it is not found automatically |

To start a new page, put `<div style="break-before: page"></div>` on its own line.

## Excel and CSV

Click a cell to see its full text or formula. Select several cells to see their sum, average and count, and copy them with Cmd+C / Ctrl+C.

CSV and TSV files still open as text. To see one as a table, right-click it and choose **Open With… → Table Viewer**. Values are shown exactly as written, so leading zeros and long IDs are kept.

## Shortcuts

| Action | Mac | Windows / Linux |
|---|---|---|
| Find | Cmd+F | Ctrl+F |
| Zoom in / out | Cmd+= / Cmd+- | Ctrl+= / Ctrl+- |
| Fit width | Cmd+0 | Ctrl+0 |
| Next / previous page | Right / Left, PageDown / PageUp | same |

## Limits

- It is a viewer: no editing, animations or transitions.
- Excel: charts, pictures, cell borders and conditional formatting are not shown, formulas are not recalculated, and password-protected files cannot be opened.
- Old `.ppt` files cannot be drawn. The viewer offers to open them in PowerPoint instead.
- Mermaid diagrams in Markdown appear as code. Links to local files become plain text in the PDF.
- Slides are redrawn from the file, so fonts you do not have, 3D charts and some effects can look different from PowerPoint.

## Build

```bash
npm install
npm run package                                    # makes the .vsix
code --install-extension ppt-pdf-viewer-0.2.0.vsix
```

Uses [pdf.js](https://github.com/mozilla/pdf.js), [pptx-renderer](https://github.com/aiden0z/pptx-renderer) and [SheetJS](https://sheetjs.com), all Apache-2.0 (licences in `dist/licenses`).
