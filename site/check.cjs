// Run against Wrangler or the deployed site. Uses the repo's Playwright dependency.
const { chromium } = require('@playwright/test')
const assert = require('node:assert/strict')
const baseURL = process.argv[2] || 'http://127.0.0.1:8821'

async function check(browser, width, colorScheme) {
  const page = await browser.newPage({
    baseURL, viewport: { width, height: 860 }, colorScheme, reducedMotion: 'reduce'
  })
  page.setDefaultTimeout(baseURL.startsWith('https:') ? 30000 : 10000)
  const errors = []
  page.on('pageerror', error => errors.push(error.message))
  page.on('request', request => {
    if (new URL(request.url()).origin !== new URL(baseURL).origin) errors.push(request.url())
  })
  page.on('response', response => {
    if (response.status() >= 400 && !response.url().endsWith('/missing-page')) errors.push(response.url())
  })

  for (const path of ['/privacy', '/terms', '/refunds', '/support', '/missing-page', '/']) {
    const response = await page.goto(path)
    assert.equal(response.status(), path === '/missing-page' ? 404 : 200, path)
    const headers = response.headers()
    assert.match(headers['cache-control'], /no-transform/)
    assert.equal(headers['x-content-type-options'], 'nosniff')
    assert.equal(headers['x-frame-options'], 'DENY')
    assert.match(headers['content-security-policy'], /frame-ancestors 'none'/)
    await page.evaluate(() => document.fonts.ready)
    assert.equal(await page.locator('html').getAttribute('data-theme'), colorScheme)
    assert.equal(await page.locator('h1').count(), 1)
    assert(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), path)
    assert(await page.evaluate(() => !document.getAnimations().length))
    assert(!await page.locator('body').innerText().then(text => text.includes('\u00b7')))
    await page.keyboard.press('Tab')
    assert(await page.evaluate(() => document.activeElement.matches(':focus-visible')
      && getComputedStyle(document.activeElement).outlineStyle !== 'none'), path)
  }

  assert.equal(await page.title(), 'Ambio')
  assert.match(await page.locator('h1').innerText(), /Draw what/)
  assert(await page.locator('h1, h2, h3').evaluateAll(headings =>
    headings.every(heading => [...heading.querySelectorAll('*'), heading].every(element =>
      getComputedStyle(element).fontStyle === 'normal'
      && getComputedStyle(element).color === getComputedStyle(heading).color))))
  if (width <= 860) {
    await page.click('#menu')
    assert(await page.locator('#navigation').isVisible())
    await page.keyboard.press('Escape')
    assert(!await page.locator('#navigation').isVisible())
  }
  const canvas = page.locator('.canvas')
  const buildings = canvas.locator('[data-system]')
  const files = canvas.locator('[data-contents]:visible li')
  assert.equal(await buildings.count(), 4)
  assert.equal(await page.locator('[data-view]').count(), 3)
  assert.doesNotMatch(await page.locator('main').innerText(), /receipt|storefront|checkout/i)
  for (const name of ['api', 'parsers', 'store', 'infra']) {
    const group = canvas.locator('[data-system=' + name + ']')
    if (name === 'parsers') await group.press('Enter')
    else await group.locator('.structure').click()
    assert.equal(await canvas.getAttribute('data-state'), 'files')
    assert.equal(await group.getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('[data-view=files]').getAttribute('aria-pressed'), 'true')
    assert.equal(await canvas.locator('.structure:visible').count(), 5)
    assert(await canvas.locator('[data-contents=' + name + ']').isVisible())
    assert.equal(await files.count(), 3)
    assert.equal(await page.locator('.explain p:visible').getAttribute('data-caption'), name)
    assert(await page.evaluate(() => !document.getAnimations().length))
    await page.keyboard.press('Escape')
    assert.equal(await canvas.getAttribute('data-state'), 'map')
    assert(await group.evaluate(node => node === document.activeElement))
  }
  await page.click('[data-view=files]')
  await page.click('[aria-label="Next system"]')
  assert.equal(await files.first().innerText(), 'server.go')
  await page.click('[aria-label="Previous system"]')
  assert.equal(await files.first().innerText(), 'analyze.go')
  const plan = canvas.locator('[data-plan]')
  for (const source of ['map', 'keyboard', 'tab']) {
    await page.click('[data-view=map]')
    if (source === 'map') await plan.locator('.structure').click()
    if (source === 'keyboard') await plan.press('Space')
    if (source === 'tab') await page.click('[data-view=sheet]')
    assert.deepEqual(await files.allTextContents(), ['engine.go', 'handler.go'])
    assert.equal(await plan.getAttribute('aria-pressed'), 'true')
    assert.equal(await page.locator('[data-view=sheet]').getAttribute('aria-pressed'), 'true')
    assert.equal(await canvas.locator('.structure:visible').count(), 5)
    assert(!await canvas.locator('.turn').isVisible())
  }
  await buildings.first().locator('.structure').click()
  assert.equal(await files.first().innerText(), 'server.go')
  await page.click('[data-view=map]')
  const clients = page.locator('.client-scroll')
  const logos = clients.locator('ul:not([aria-hidden]) img')
  assert.equal(await logos.count(), 12)
  await logos.evaluateAll(images => Promise.all(images.map(image => image.decode())))
  assert.equal(await page.locator('.autoplay').getAttribute('aria-label'), 'Start scrolling')
  const offset = () => clients.evaluate(rail => rail.scrollLeft)
  await page.click('[data-step="-1"]')
  assert(await offset() > 0)
  await page.click('[data-step="1"]')
  assert(await clients.evaluate(rail => Math.abs(rail.scrollLeft - rail.firstElementChild.offsetWidth) <= 1))
  await page.click('.autoplay')
  await page.waitForFunction(() => {
    const rail = document.querySelector('.client-scroll')
    return rail.scrollLeft > 1 && rail.scrollLeft < rail.firstElementChild.offsetWidth
  })
  await page.click('.autoplay')
  assert.equal(await page.locator('.autoplay').getAttribute('aria-label'), 'Start scrolling')
  const tour = page.locator('.player video')
  const chapters = page.locator('#chapters a')
  const toggle = page.locator('.playback')
  await tour.scrollIntoViewIfNeeded()
  assert(await tour.evaluate(video => video.muted && video.paused && !video.currentTime))
  assert.equal(await chapters.count(), 5)
  for (const i of [2, 4, 1, 0, 3]) {
    await chapters.nth(i).click()
    await page.waitForFunction(start => {
      const video = document.querySelector('.player video')
      return !video.paused && video.currentTime > start && video.currentTime < start + 5
    }, [0, 7, 14, 19, 24][i])
    assert.equal(await chapters.nth(i).getAttribute('aria-current'), 'step')
  }
  await toggle.click()
  assert(await tour.evaluate(video => video.paused))
  const timeline = page.locator('.transport input')
  await timeline.hover()
  assert(await page.locator('.preview').isVisible())
  assert.equal(await chapters.nth(3).getAttribute('aria-current'), 'step')
  await timeline.press('Home')
  assert.equal(await tour.evaluate(video => video.currentTime), 0)
  await page.click('.expand')
  await page.waitForFunction(() => document.fullscreenElement?.matches('.player'))
  await page.click('.expand')
  await page.waitForFunction(() => !document.fullscreenElement)
  await tour.evaluate(video => { video.currentTime = 29.8 })
  await toggle.click()
  await page.waitForSelector('[aria-label="Replay walkthrough"]')
  await toggle.click()
  await page.waitForFunction(() => {
    const video = document.querySelector('.player video')
    return !video.paused && video.currentTime < 2
  })
  await page.click('#watch')
  await page.waitForFunction(() => document.querySelector('dialog video').currentTime > 0)
  assert(await tour.evaluate(video => video.paused))
  await page.keyboard.press('Escape')
  await page.waitForFunction(() => document.querySelector('dialog video').paused)
  const reader = page.locator('ambio-replay')
  await reader.scrollIntoViewIfNeeded()
  const step = reader.locator('.ambio-case__step')
  await step.waitFor()
  assert.match(await step.innerText(), /Clearing the filter/)
  assert.match(await step.innerText(), /changes the size/)
  await step.getByText('Sample calls (2)').click()
  assert.match(await step.innerText(), /files.length: 3 → 2/)
  await step.locator('.ambio-case__anchor').first().click()
  assert.match(await reader.locator('dialog').innerText(), /files\[:\] =/)
  await page.keyboard.press('Escape')
  await reader.locator('.ambio-case__step-index').click()
  await reader.locator('.ambio-case__step-list button').nth(3).click()
  assert.match(await step.innerText(), /Exit 0/)
  await step.locator('.ambio-case__run > summary').click()
  await step.locator('.ambio-case__anchor').first().click()
  assert.doesNotMatch(await reader.locator('dialog').innerText(), /files\[:\] =/)
  await reader.locator('dialog button').click()
  await step.press('End')
  assert.match(await step.innerText(), /Fix verified by R2/)
  await reader.getByRole('button', { name: 'Exit replay' }).click()
  await reader.getByRole('button', { name: 'Reopen investigation' }).click()
  await reader.getByRole('button', { name: 'Play', exact: true }).click()
  await reader.getByRole('button', { name: 'Pause', exact: true }).click()
  const bounds = await reader.locator('.ambio-case').boundingBox()
  assert(bounds.x >= 0 && bounds.x + bounds.width <= width)
  assert.equal(await page.locator('.remote use[href="#envelope"]').count(), 1)
  assert.equal(await page.locator('.message').evaluate(letter => letter.getAnimations().length), 0)
  assert.doesNotMatch(await page.locator('#phone').innerText(), /Example session|Claude Code/)
  await page.click('#theme')
  await page.goto('/support')
  assert.notEqual(await page.locator('html').getAttribute('data-theme'), colorScheme)
  assert(await page.locator('a[href="mailto:support@useambio.com"]').count())
  assert.deepEqual(errors, [])
  await page.close()
  console.log('Passed', baseURL, width, colorScheme)
}

async function checkAutoplay(browser) {
  const page = await browser.newPage({
    baseURL, viewport: { width: 1366, height: 768 }, reducedMotion: 'no-preference'
  })
  page.setDefaultTimeout(baseURL.startsWith('https:') ? 30000 : 10000)
  let requests = 0
  page.on('request', request => {
    if (request.url().endsWith('/rules-engine.mp4')) requests++
  })
  await page.goto('/')
  const tour = page.locator('.player video')
  assert.equal(requests, 0)
  await page.click('nav a[href="/#product"]')
  await page.waitForFunction(() => document.querySelector('.player video').currentTime > 0)
  assert.equal(requests, 1)
  await page.evaluate(() => window.scrollTo(0, 0))
  await page.waitForFunction(() => document.querySelector('.player video').paused)
  await page.click('nav a[href="/#product"]')
  await page.waitForFunction(() => !document.querySelector('.player video').paused)
  await page.click('.playback')
  await page.locator('#phone').evaluate(section => section.scrollIntoView())
  await tour.scrollIntoViewIfNeeded()
  assert(await tour.evaluate(video => video.paused))
  await page.close()
  console.log('Passed', baseURL, 'walkthrough playback')
}

async function main() {
  const browser = await chromium.launch({ channel: process.env.BROWSER_CHANNEL || 'chrome' })
  try {
    await checkAutoplay(browser)
    for (const width of [375, 1440]) {
      for (const theme of ['light', 'dark']) await check(browser, width, theme)
    }
  } finally {
    await browser.close()
  }
}
main().catch(error => {
  console.error(error)
  process.exitCode = 1
})
