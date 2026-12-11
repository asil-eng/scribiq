<p align="center">
  <picture>
    <source media="(prefers-color-scheme: dark)" srcset="public/scribiq-logo-dark.png">
    <img src="public/scribiq-logo.png" alt="Scribiq" width="220">
  </picture>
</p>

<p align="center">
  <b><a href="https://asil-eng.github.io/scribiq/">Website</a></b> · <b><a href="https://scribiq-rho.vercel.app">Try it now</a></b>
</p>

# Scribiq

Handwritten notes in the browser: a pressure-sensitive pen, highlighter,
eraser, lasso, shapes (with draw-and-hold snapping), laser pointer, PDF
import, pasting pictures, light/dark paper, zoom and page swiping - with an
unlimited notebook library.

**Everything stays on your device.** Notebooks are saved in the browser
(IndexedDB) - there are no accounts and nothing is uploaded, so there are no
limits beyond the device's own storage. Use *Download backup* / *Import
backup* (`.scribiq` files) to keep a copy or move a notebook to another
device. Works offline and can be installed as an app from Chrome.

Works best in Chrome or Edge (desktop) with a pen tablet or trackpad.

## Develop

```bash
npm install
npm run dev
```

Built with Next.js 16, React 19, Tailwind CSS 4, perfect-freehand, pdf.js and pdf-lib.

`public/pdf.worker.min.mjs` is a copy of
`node_modules/pdfjs-dist/build/pdf.worker.min.mjs` and must be re-copied
whenever `pdfjs-dist` is upgraded.

## License

[MIT](LICENSE)
