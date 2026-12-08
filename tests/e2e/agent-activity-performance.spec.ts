import { canvasDenseFixture } from '../fixtures/canvasScale'
import { _electron as electron, expect, test, type ElectronApplication, type Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { canvasViewportSettled } from './canvasComponentCounts'
import { appWindow } from './appWindow'

// Two agents working fast on a dense map: what that costs the canvas. The
// structural limits hold on any machine; frame timings print with
// AMBIO_PERF_PROFILE=1 for profiling runs.

let app: ElectronApplication | undefined
let home = ''
let page: Page

test.beforeEach(async () => {
  home = mkdtempSync(join(tmpdir(), 'ambio-agent-perf-'))
  const appData = join(home, 'AppData', 'Roaming')
  const localAppData = join(home, 'AppData', 'Local')
  mkdirSync(appData, { recursive: true }); mkdirSync(localAppData, { recursive: true })
  const { ELECTRON_RUN_AS_NODE: _node, ELECTRON_RENDERER_URL: _url, ...env } = process.env
  app = await electron.launch({
    args: ['.'],
    env: { ...env, HOME: home, USERPROFILE: home, APPDATA: appData, LOCALAPPDATA: localAppData, AMBIO_E2E: '1', AMBIO_E2E_HOME: '1' },
  })
  page = await appWindow(app)
  await page.waitForURL(/e2e=1/)
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.route(/^http:\/\/127\.0\.0\.1:\d+\//, async route => {
    const url = new URL(route.request().url())
    let json: unknown = []
    if (url.pathname === '/api/agent/presence') json = { connected: false, connections: [] }
    else if (url.pathname === '/api/canvas/history') json = { messages: [], availableCount: 0, nextCursor: '' }
    await route.fulfill({ json })
  })
  const floorUrl = new URL(page.url()); floorUrl.searchParams.delete('home')
  await page.goto(floorUrl.toString())
  await page.waitForFunction(() => Boolean((window as any).__ambioGraphStore))
})

test.afterEach(async () => {
  await app?.close()
  if (home) rmSync(home, { recursive: true, force: true })
})

/** Plays two agents for `ms`: reads, edits (each with its file's change), thoughts and new links. */
async function playAgents(ms: number) {
  await page.evaluate(async ms => {
    const store = (window as any).__ambioGraphStore
    const files = store.getState().files.filter((file: any) => file.systemId)
    const threads = [{ id: 'perf-a', agent: 'codex' }, { id: 'perf-b', agent: 'antigravity-cli' }]
    const end = performance.now() + ms
    let n = 0
    while (performance.now() < end) {
      for (const thread of threads) {
        const file = files[(n * 7 + (thread.id === 'perf-a' ? 0 : 13)) % files.length]
        const edit = n % 3 === 0
        const base = { workspaceId: 'demo', threadId: thread.id, agent: thread.agent, at: Date.now() }
        if (n % 4 === 1) store.getState().applyAgentFileStep({ ...base, itemId: `t${n}`, targets: [], thought: `Checking how step ${n} fits with the rest of the module.` })
        else store.getState().applyAgentFileStep({ ...base, itemId: `s${n}`, targets: [{ path: file.path, operation: edit ? 'edit' : 'read' }] })
        if (edit) {
          const current = store.getState().files.find((candidate: any) => candidate.id === file.id)
          store.getState().applyDbPatch({ type: 'file:updated', payload: { file: { ...current, lineCount: (current.lineCount ?? 10) + 1 }, change: 'updated', animate: true } })
          const other = files[(n * 11 + 3) % files.length]
          store.getState().applyDbPatch({ type: 'relationship:changed', payload: { src: file.id, dst: other.id, originId: file.id, relationship: 'CALLS', change: n % 2 ? 'added' : 'removed', animate: true } })
        }
      }
      n++
      await new Promise(resolve => setTimeout(resolve, 220))
    }
  }, ms)
}

async function measure(run: () => Promise<void>) {
  const cdp = process.env.AMBIO_PERF_CPU ? await page.context().newCDPSession(page) : undefined
  if (cdp) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 200 }); await cdp.send('Profiler.start') }
  await page.evaluate(() => {
    const w = window as any
    w.__perf = { frames: [], long: [], preparing: 0, running: true }
    w.__ambioPerfTrace.start()
    let previous = performance.now()
    const frame = (now: number) => { w.__perf.frames.push(now - previous); previous = now; if (w.__perf.running) requestAnimationFrame(frame) }
    requestAnimationFrame(frame)
    w.__perf.longObserver = new PerformanceObserver(list => w.__perf.long.push(...list.getEntries().map(e => e.duration)))
    w.__perf.longObserver.observe({ entryTypes: ['longtask'] })
    let shown = false
    w.__perf.prep = setInterval(() => {
      const now = Boolean(document.querySelector('.ambio-canvas-preparation'))
      if (now && !shown) w.__perf.preparing++
      shown = now
    }, 16)
  })
  const tracing = process.env.AMBIO_PERF_TRACE ? await page.context().newCDPSession(page) : undefined
  const events: any[] = []
  if (tracing) {
    tracing.on('Tracing.dataCollected', ({ value }: any) => events.push(...value))
    await tracing.send('Tracing.start', { categories: 'devtools.timeline,blink', transferMode: 'ReportEvents' })
  }
  await run()
  if (tracing) {
    const done = new Promise(resolve => tracing.once('Tracing.tracingComplete', resolve))
    await tracing.send('Tracing.end')
    await done
    const totals = new Map<string, { ms: number; count: number }>()
    for (const event of events) if (event.ph === 'X' && event.dur) {
      const total = totals.get(event.name) ?? { ms: 0, count: 0 }
      total.ms += event.dur / 1000; total.count++
      totals.set(event.name, total)
    }
    console.log('AGENT_PERF trace', JSON.stringify([...totals].sort((a, b) => b[1].ms - a[1].ms).slice(0, 22).map(([name, t]) => `${Math.round(t.ms)}ms ${t.count}x ${name}`)))
  }
  if (cdp) {
    const { profile } = await cdp.send('Profiler.stop') as any
    // Self time by function, the heaviest first.
    const self = new Map<string, number>()
    const byId = new Map(profile.nodes.map((node: any) => [node.id, node]))
    const dt = new Map<number, number>()
    profile.samples.forEach((id: number, index: number) => dt.set(id, (dt.get(id) ?? 0) + (profile.timeDeltas[index] ?? 0)))
    for (const [id, us] of dt) {
      const node: any = byId.get(id)
      const frame = node.callFrame
      const key = `${frame.functionName || '(anon)'} ${String(frame.url).split('/').pop()}:${frame.lineNumber}`
      self.set(key, (self.get(key) ?? 0) + us / 1000)
    }
    console.log('AGENT_PERF cpu', JSON.stringify([...self].sort((a, b) => b[1] - a[1]).slice(0, 30).map(([k, ms]) => `${Math.round(ms)}ms ${k}`)))
  }
  return page.evaluate(() => {
    const w = window as any
    w.__perf.running = false
    w.__perf.longObserver.disconnect()
    clearInterval(w.__perf.prep)
    const frames = [...w.__perf.frames].sort((a: number, b: number) => a - b)
    const pick = (q: number) => Math.round(frames[Math.min(frames.length - 1, Math.floor(frames.length * q))] ?? 0)
    const stages = w.__ambioPerfTrace.summary().stages
    w.__ambioPerfTrace.stop()
    return {
      frames: frames.length, p50: pick(0.5), p95: pick(0.95), max: Math.round(frames.at(-1) ?? 0),
      over50: frames.filter((ms: number) => ms > 50).length,
      longTasks: w.__perf.long.length, longMs: Math.round(w.__perf.long.reduce((sum: number, ms: number) => sum + ms, 0)),
      preparing: w.__perf.preparing,
      projections: stages['scene.floor-projection']?.count ?? 0,
      stages: Object.fromEntries(Object.entries(stages).map(([stage, total]: [string, any]) => [stage, `${total.count}x ${Math.round(total.totalMs)}ms`])),
    }
  })
}

async function loadDenseMap() {
  const templates = await page.evaluate(() => {
    const state = (window as any).__ambioGraphStore.getState()
    return { system: state.systems[0], file: state.files[0] }
  })
  await page.evaluate(snap => (window as any).__ambioGraphStore.getState().applySnapshot(snap), canvasDenseFixture(templates, 24))
  await expect.poll(() => page.locator('.react-flow__node-system').count()).toBeGreaterThan(20)
  await page.getByRole('button', { name: 'Fit view', exact: true }).click()
  await page.waitForFunction(canvasViewportSettled, undefined, { polling: 'raf' })
  // Every file on screen, as when you watch agents work up close.
  await page.getByRole('slider', { name: 'Canvas nesting depth' }).press('End')
  await expect.poll(() => page.locator('.react-flow__node-file').count()).toBeGreaterThan(20)
  await page.waitForTimeout(1200)
}

test('two fast agents on a dense map never send the map back to preparing', async () => {
  test.setTimeout(120_000)
  await loadDenseMap()
  let layers = 0
  const layerTree = process.env.AMBIO_PERF_LAYERS ? await page.context().newCDPSession(page) : undefined
  if (layerTree) {
    let latest: any[] = []
    layerTree.on('LayerTree.layerTreeDidChange', ({ layers: list }: any) => { if (list) { layers = Math.max(layers, list.length); latest = list } })
    ;(globalThis as any).__layerReasons = async () => {
      const reasons = new Map<string, number>()
      for (const layer of latest) {
        try {
          const { compositingReasonIds } = await layerTree.send('LayerTree.compositingReasons', { layerId: layer.layerId }) as any
          let label = ''
          if (layer.backendNodeId) {
            try {
              const { node } = await layerTree.send('DOM.describeNode', { backendNodeId: layer.backendNodeId }) as any
              const cls = (node.attributes ?? []).find((_: string, i: number, all: string[]) => all[i - 1] === 'class') ?? ''
              label = `${node.nodeName.toLowerCase()}.${String(cls).split(' ')[0]}`
            } catch {}
          }
          const key = `${(compositingReasonIds ?? []).join('+')} @ ${label}`
          reasons.set(key, (reasons.get(key) ?? 0) + 1)
        } catch {}
      }
      return [...reasons].sort((a, b) => b[1] - a[1]).slice(0, 25).map(([k, n]) => `${n}x ${k}`)
    }
    await layerTree.send('LayerTree.enable')
  }
  const animations: string[] = []
  const sampler = process.env.AMBIO_PERF_LAYERS ? setInterval(() => void page.evaluate(() => {
    const counts = new Map<string, number>()
    for (const animation of document.getAnimations()) {
      const target = (animation.effect as KeyframeEffect | null)?.target as Element | null
      const key = `${(animation as any).animationName ?? 'waapi'} on ${target?.getAttribute('class')?.split(' ')[0] ?? target?.tagName}`
      counts.set(key, (counts.get(key) ?? 0) + 1)
    }
    return [...counts].map(([key, count]) => `${count}x ${key}`).join(' | ')
  }).then(text => animations.push(text)).catch(() => {}), 1000) : undefined
  const result = await measure(async () => { await playAgents(4000); if (layerTree) console.log('AGENT_PERF reasons', JSON.stringify(await (globalThis as any).__layerReasons())); await playAgents(4000) })
  if (sampler) clearInterval(sampler)
  if (layerTree) console.log('AGENT_PERF layers', layers, animations.slice(2, 5).join(' ## '))
  if (process.env.AMBIO_PERF_PROFILE) console.log('AGENT_PERF canvas', JSON.stringify(result))
  // An edit changes a file's contents, not where anything is: the map stays prepared.
  expect(result.preparing, 'times "Preparing map" showed').toBe(0)
})

test('the agent panel open beside the map while agents work', async () => {
  test.skip(!process.env.AMBIO_PERF_PROFILE, 'profiling run only')
  test.setTimeout(120_000)
  await loadDenseMap()
  await page.getByRole('button', { name: /Message agent/i }).first().click()
  await page.waitForTimeout(800)
  const result = await measure(() => playAgents(8000))
  console.log('AGENT_PERF panel', JSON.stringify(result))
})
