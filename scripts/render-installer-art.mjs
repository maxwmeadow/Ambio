// Draw the Windows installer's art from the approved wordmark: the sidebar of
// the welcome and finish pages (164x314) and the header of the other pages
// (150x57), as the 24-bit BMPs NSIS reads. Run on Windows with Edge, or with
// Playwright's Chromium installed elsewhere; commit the output.
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from '@playwright/test'

const root = fileURLToPath(new URL('..', import.meta.url))
const destination = path.join(root, 'resources', 'windows')
const branding = path.join(root, 'src/renderer/assets/branding')
const reversed = await fs.readFile(path.join(branding, 'wordmark-reversed.svg'), 'utf8')
const wordmark = await fs.readFile(path.join(branding, 'wordmark.svg'), 'utf8')
const previews = process.argv[2] ? path.resolve(process.argv[2]) : null

// The page colors in resources/windows/installer.nsh match these.
const GREEN = '#244b45'
const CREAM = '#f5f3ed'

// A quiet piece of the map: systems as boxes, the ways they use each other as lines.
const map = `<svg viewBox="0 0 164 200" xmlns="http://www.w3.org/2000/svg" fill="none">
  <g stroke="#3d6a62" stroke-width="1.2">
    <path d="M44 48V84H96M121 98V124M44 84V140"/>
  </g>
  <g stroke="#4f7d73" stroke-width="1.2" fill="#2b5750">
    <rect x="18" y="26" width="52" height="22" rx="4"/>
    <rect x="96" y="70" width="50" height="28" rx="4"/>
    <rect x="70" y="124" width="58" height="22" rx="4"/>
    <rect x="18" y="140" width="40" height="20" rx="4"/>
  </g>
  <circle cx="96" cy="84" r="3" fill="#b79543"/>
</svg>`

const sidebar = `<div style="position:relative;width:164px;height:314px;background:${GREEN};overflow:hidden">
  <div style="position:absolute;left:18px;top:28px;width:104px">${reversed}</div>
  <div style="position:absolute;left:0;bottom:0;width:164px;height:200px;opacity:.9">${map}</div>
</div>`
const header = `<div style="position:relative;width:150px;height:57px;background:${CREAM}">
  <div style="position:absolute;right:14px;top:18px;width:76px">${wordmark}</div>
</div>`

/** A 24-bit bottom-up BMP from a page screenshot's raw RGBA pixels. */
function bmp(width, height, rgba) {
  const stride = Math.ceil(width * 3 / 4) * 4
  const file = Buffer.alloc(54 + stride * height)
  file.write('BM', 0)
  file.writeUInt32LE(file.length, 2)
  file.writeUInt32LE(54, 10)
  file.writeUInt32LE(40, 14)
  file.writeInt32LE(width, 18)
  file.writeInt32LE(height, 22)
  file.writeUInt16LE(1, 26)
  file.writeUInt16LE(24, 28)
  file.writeUInt32LE(stride * height, 34)
  for (let y = 0; y < height; y++) {
    const row = 54 + (height - 1 - y) * stride
    for (let x = 0; x < width; x++) {
      const source = (y * width + x) * 4
      file[row + x * 3] = rgba[source + 2]
      file[row + x * 3 + 1] = rgba[source + 1]
      file[row + x * 3 + 2] = rgba[source]
    }
  }
  return file
}

const browser = await chromium.launch(process.platform === 'win32' ? { channel: 'msedge', headless: true } : { headless: true })
try {
  const page = await browser.newPage({ deviceScaleFactor: 1 })
  async function render(html, width, height, name) {
    await page.setViewportSize({ width, height })
    await page.setContent(`<style>html,body{margin:0}svg{display:block;width:100%;height:auto}</style>${html}`)
    // Read the pixels back through a canvas: screenshots are PNG, NSIS wants BMP.
    const png = await page.screenshot({ clip: { x: 0, y: 0, width, height } })
    const pixels = await page.evaluate(async ({ data, width, height }) => {
      const image = await createImageBitmap(new Blob([new Uint8Array(data)], { type: 'image/png' }))
      const canvas = new OffscreenCanvas(width, height)
      const context = canvas.getContext('2d')
      context.drawImage(image, 0, 0)
      return Array.from(context.getImageData(0, 0, width, height).data)
    }, { data: Array.from(png), width, height })
    await fs.writeFile(path.join(destination, name), bmp(width, height, Uint8Array.from(pixels)))
    // `node scripts/render-installer-art.mjs <folder>` also saves PNGs there to look at.
    if (previews) await fs.writeFile(path.join(previews, name.replace(/\.bmp$/, '.png')), png)
  }
  await render(sidebar, 164, 314, 'installer-sidebar.bmp')
  await render(header, 150, 57, 'installer-header.bmp')
} finally {
  await browser.close()
}
