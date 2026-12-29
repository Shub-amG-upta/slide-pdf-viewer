# Slide & PDF Viewer

View PowerPoint and PDF files inside VS Code. Everything runs on your machine; no file is uploaded.

- Thumbnails, page navigation, zoom, fit to width or whole page
- Find text in slides and PDFs
- Present mode, full screen (arrow keys or click to move, Esc to leave)
- Reloads by itself when the file changes, for example after a LaTeX build
- Password-protected PDFs

| Action | Mac | Windows / Linux |
|---|---|---|
| Find | Cmd+F | Ctrl+F |
| Zoom in / out | Cmd+= / Cmd+- | Ctrl+= / Ctrl+- |
| Fit width | Cmd+0 | Ctrl+0 |
| Next / previous page | Right / Left, PageDown / PageUp | same |

## Limits

- It is a viewer: no editing, animations or transitions.
- Old `.ppt` files cannot be drawn. The viewer offers to open them in PowerPoint instead.
- Slides are redrawn from the file, so fonts you do not have, 3D charts and some effects can look different from PowerPoint.

## Build

```bash
npm install
npm run package                                    # makes the .vsix
code --install-extension slide-pdf-viewer-0.1.0.vsix
```

Uses [pdf.js](https://github.com/mozilla/pdf.js) and [pptx-renderer](https://github.com/aiden0z/pptx-renderer), both Apache-2.0 (licences in `dist/licenses`).
