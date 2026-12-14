// Build the iPhone artwork from this study and Ambio's existing connector marks.
// Run with node docs/design-explorations/ios/render.cjs from the repo.
const { chromium } = require('@playwright/test')
const path = require('node:path')
const { pathToFileURL } = require('node:url')
const fs = require('node:fs')
const destination = path.resolve(__dirname, '../../../mobile/assets/remote')
const marks = path.resolve(__dirname, '../../../src/renderer/assets/connectors')
async function render() {
  fs.mkdirSync(destination, { recursive: true })
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' })
  try {
    const page = await browser.newPage({ deviceScaleFactor: 3 })
    async function raster(file, name, width, height, fragment = '') {
      await page.setViewportSize({ width, height })
      await page.goto(pathToFileURL(file).href + fragment)
      await page.evaluate(() => {
        const svg = document.documentElement
        svg.setAttribute('width', innerWidth)
        svg.setAttribute('height', innerHeight)
      })
      await page.screenshot({ path: path.join(destination, name + '.png'), omitBackground: true })
    }
    for (const theme of ['day', 'night']) {
      await raster(path.join(__dirname, 'assets/lookout.svg'), theme, 393, 330, theme === 'night' ? '#night' : '')
    }
    for (const id of ['claude', 'codex', 'antigravity', 'cursor', 'githubcopilot', 'devin', 'grok', 'meta']) {
      await raster(path.join(marks, id + '.svg'), id, 32, 32)
    }
    fs.copyFileSync(path.join(marks, 'GITHUB-COPILOT-LICENSE.txt'), path.join(destination, 'GITHUB-COPILOT-LICENSE.txt'))
  } finally {
    await browser.close()
  }
}
render().catch(error => { console.error(error); process.exitCode = 1 })
