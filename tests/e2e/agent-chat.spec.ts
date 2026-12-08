import { _electron as electron, expect, test } from '@playwright/test'
import { agentMenu, agentSetup } from './agentGuides'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { createServer } from 'node:http'
import { appWindow } from './appWindow'

test('integrated chat configures a service, streams follow-ups, keeps its agent per conversation and resumes history', async () => {
  // On Linux CI OpenCode stops answering (chat:snapshot times out) after the
  // first turn's tool call; see WORK.md `chat-e2e-linux-stall`.
  test.fixme(process.platform === 'linux' && !!process.env.CI, 'OpenCode stalls in this journey on Linux CI')
  test.setTimeout(90000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-chat-ui-'))
  const root = path.join(home, 'project'); fs.mkdirSync(root); fs.mkdirSync(path.join(home, '.ambio'))
  fs.writeFileSync(path.join(root, 'app.ts'), 'export const app = true\n')
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Chat fixture', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  const requests: any[] = []
  let finishHeldTurn: (() => void) | undefined
  const service = createServer(async (req, res) => {
    expect(req.headers.authorization).toBe('Bearer fixture-ui-key')
    if (req.url === '/v1/models') { res.setHeader('content-type', 'application/json'); res.end(JSON.stringify({ data: [{ id: 'fixture-model' }] })); return }
    const chunks: Buffer[] = []; for await (const chunk of req) chunks.push(chunk)
    const request = JSON.parse(Buffer.concat(chunks).toString())
    requests.push(request)
    res.writeHead(200, { 'content-type': 'text/event-stream' })
    const delta = (value: object, finish: string | null = null) => res.write(`data: ${JSON.stringify({ id: 'ui-test', object: 'chat.completion.chunk', created: 1, model: 'fixture-model', choices: [{ index: 0, delta: value, finish_reason: finish }] })}\n\n`)
    const emit = (content: string, finish: string | null = null) => delta({ content }, finish)
    const last = request.messages?.filter((message: { role: string }) => message.role === 'user').at(-1)
    if (JSON.stringify(last)?.includes('Explain this architecture.') && !request.messages?.some((message: { role: string }) => message.role === 'tool')) {
      delta({ role: 'assistant', tool_calls: [{ index: 0, id: 'call_app_read', type: 'function', function: { name: 'read', arguments: JSON.stringify({ filePath: path.join(root, 'app.ts') }) } }] })
      delta({}, 'tool_calls'); res.end('data: [DONE]\n\n'); return
    }
    if (JSON.stringify(last)?.includes('What should we change next?')) {
      emit('Considering the next change.')
      finishHeldTurn = () => { emit('', 'stop'); res.end('data: [DONE]\n\n') }
      return
    }
    if (JSON.stringify(last)?.includes('Hold a partial reply.')) {
      emit('This partial reply should stay.')
      return
    }
    emit('Your UI depends on ')
    const timer = setTimeout(() => { emit('Storage.'); emit('', 'stop'); res.end('data: [DONE]\n\n') }, 1500)
    res.on('close', () => clearTimeout(timer))
  })
  await new Promise<void>(resolve => service.listen(0, '127.0.0.1', resolve))
  const address = service.address(); if (!address || typeof address === 'string') throw new Error('No fixture service')
  // The app, its renderer and the harness's Ambio MCP server all reach this
  // stand-in archd through the home's daemon.json, never a daemon the
  // developer has running, and the MCP server finds a token so it starts none.
  const archdBody = (pathname: string) => pathname === '/api/canvas/history' ? { messages: [], nextCursor: '', availableCount: 0 } : pathname === '/api/agent/presence' ? { connected: false, connections: [] } : []
  const archd = createServer((req, res) => {
    const pathname = new URL(req.url ?? '/', 'http://archd').pathname
    const known = req.method === 'GET' && ['/api/canvas/history', '/api/agent/presence'].includes(pathname)
    res.writeHead(known ? 200 : 404, { 'content-type': 'application/json' })
    res.end(JSON.stringify(known ? archdBody(pathname) : { error: 'Not served by the test daemon.' }))
  })
  await new Promise<void>(resolve => archd.listen(0, '127.0.0.1', resolve))
  const archdPort = (archd.address() as { port: number }).port
  const daemonData = path.join(home, '.ambio', 'data'); fs.mkdirSync(daemonData)
  fs.writeFileSync(path.join(daemonData, 'api-token'), 'e2e-stand-in-archd-token-0123456789abcdef')
  fs.writeFileSync(path.join(daemonData, 'daemon.json'), JSON.stringify({ pid: process.pid, version: 'e2e', headless: true, apiPort: archdPort, wsPort: archdPort, runtimePort: archdPort }))
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  // Electron's crash reporter needs a profile under the stand-in home on Windows.
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const launch = () => electron.launch({ args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])], env: {
    ...env, HOME: home, USERPROFILE: home, ...windowsProfile, AMBIO_E2E: '1', AMBIO_E2E_ROOT: root,
    // OpenCode finds the real profile on Windows whatever HOME says; keep the developer's Claude Code and agent skills out.
    OPENCODE_DISABLE_CLAUDE_CODE: '1', OPENCODE_DISABLE_EXTERNAL_SKILLS: '1',
  } })
  let app = await launch()
  const routeArchd = async (page: Awaited<ReturnType<typeof app.firstWindow>>) => {
    await page.route(new RegExp(`^http://127\\.0\\.0\\.1:(774[34]|${archdPort})/`), async route => {
      await route.fulfill({ status: 200, contentType: 'application/json', body: JSON.stringify(archdBody(new URL(route.request().url()).pathname)) })
    })
  }
  try {
    let page = await appWindow(app); await page.setViewportSize({ width: 1400, height: 1000 })
    await routeArchd(page)
    await page.getByRole('button', { name: /^Message agent/ }).click()
    const inbox = page.getByRole('complementary', { name: 'Agent inbox' })
    const destination = agentMenu(inbox)
    const intro = page.getByRole('dialog', { name: /^Before you use / })
    // With no agent Ambio can run and no model service, nothing is chosen, so there is nothing to introduce.
    await expect(intro).toHaveCount(0)
    await destination.open()
    await expect(destination.group('Built into Ambio')).toHaveText(['Ambio chat'])
    await destination.choose('@chat')
    await expect(intro).toContainText('A conversation keeps its connection')
    await intro.getByRole('button', { name: 'Got it' }).click()
    const setup = agentSetup(inbox)
    await setup.showRows()
    await expect(setup.panel.getByRole('button', { name: 'Model: Choose a connection first' })).toBeDisabled()
    await setup.panel.getByRole('button', { name: 'Connection Set up connection' }).click()
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    // A provider is chosen first; its name sits under Advanced settings.
    await settings.getByRole('button', { name: 'Add OpenAI-compatible API connection' }).click()
    await settings.getByText('Advanced settings').click()
    await settings.getByRole('textbox', { name: 'Service name' }).fill('My local test service')
    await settings.getByRole('textbox', { name: 'Service URL' }).fill(`http://127.0.0.1:${address.port}/v1`)
    await settings.getByLabel('Service API key').fill('fixture-ui-key')
    await settings.getByRole('button', { name: 'Test connection & find models' }).click()
    await expect(settings.getByRole('status')).toContainText('Connected')
    await expect(settings.getByLabel('Service model')).toHaveValue('fixture-model')
    await settings.getByRole('button', { name: 'Save service' }).click()
    await expect(settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Connections', exact: true })).toHaveAttribute('aria-current', 'page')
    await expect(settings.getByRole('button', { name: 'Edit My local test service' })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('settings-connections.png') })
    await settings.getByRole('button', { name: 'Close', exact: true }).click()
    const pickConnection = async (name: string) => {
      await setup.showRows()
      await setup.panel.getByRole('button', { name: /^Connection / }).click()
      await inbox.getByRole('menu', { name: 'Chat connections' }).getByRole('menuitemradio', { name, exact: true }).click()
    }
    await expect(setup.trigger).toHaveAccessibleName('Client and model: Ambio chat, fixture-model')
    await expect(inbox.locator('.ambio-agent-setup__trigger')).toHaveCount(1)
    const savedProviders = await page.evaluate(() => window.ambio.chatProviders())
    await app.evaluate(({ ipcMain }, providers) => {
      ipcMain.removeHandler('chat:providers')
      ipcMain.handle('chat:providers', () => [...providers, {
        id: 'chatgpt-fixture', auth: 'chatgpt', name: 'ChatGPT (Connection 1)', kind: 'openai', baseUrl: 'https://api.openai.com/v1',
        model: 'other-model', models: ['other-alternate'], hasKey: true, persistentKey: true,
      }])
    }, savedProviders)
    await page.evaluate(() => window.dispatchEvent(new Event('ambio:chat-providers-changed')))
    await expect(inbox.getByText('Choose a connection for Ambio chat.')).toBeVisible()
    await pickConnection('ChatGPT')
    await expect(inbox.getByText('Using ChatGPT plan')).toHaveCount(0)
    await expect(inbox.getByRole('button', { name: 'Manage usage' })).toHaveCount(0)
    await expect(setup.panel.locator('.ambio-agent-setup__label')).toHaveText(['Client', 'Connection', 'Model'])
    await expect(setup.panel.getByRole('button', { name: 'Client: Ambio chat' })).toBeVisible()
    await expect(setup.panel.getByRole('button', { name: 'Model: other-model' })).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('composer-client-connection-model.png') })
    await setup.openModels()
    await expect(setup.models.getByRole('menuitemradio')).toHaveText(['other-model', 'other-alternate'])
    await setup.chooseModel('other-alternate')
    await expect(setup.models.getByRole('menuitemradio', { name: 'other-alternate', checked: true })).toBeVisible()
    await expect(setup.trigger).toHaveAccessibleName('Client and model: Ambio chat, other-alternate')
    await pickConnection('My local test service')
    await expect(setup.panel.getByRole('button', { name: 'Model: fixture-model' })).toBeVisible()
    await setup.close()
    // There is no choice of mode: the message is sent as it is.
    await expect(inbox.getByRole('button', { name: /^Request type/ })).toHaveCount(0)
    const composer = inbox.getByRole('textbox', { name: 'Instruction for your agent' })
    const messages = inbox.getByLabel('Messages')
    await page.evaluate(filePath => {
      const store = (window as unknown as { __ambioGraphStore: typeof import('../../src/renderer/store/graphStore').useGraphStore }).__ambioGraphStore.getState()
      const file = store.files.find(entry => entry.systemId && store.systems.some(system => system.id === entry.systemId))!
      store.applyDbPatch({ type: 'file:updated', payload: { ...file, path: filePath, relPath: 'app.ts' } })
    }, path.join(fs.realpathSync(root), 'app.ts'))
    await composer.fill('Explain this architecture.')
    await inbox.getByRole('button', { name: 'Send to Ambio chat' }).click()
    await inbox.getByRole('button', { name: 'Close agent inbox' }).click()
    // Ambio chat's cursor goes to the file it reads; its name opens the step.
    const readMark = page.getByRole('button', { name: /^Ambio(, .+)?: Reading app\.ts$/ })
    await expect(readMark).toBeVisible({ timeout: 30000 })
    await readMark.click()
    await expect(inbox.locator('.ambio-turn__tool-item[data-open] .ambio-turn__tool-detail')).toContainText('app.ts')
    await expect(inbox.getByRole('button', { name: /Show .*on map/ })).toHaveCount(0)
    await expect(messages).toContainText('Your UI depends on', { timeout: 30000 })
    await expect(messages).toContainText('Your UI depends on Storage.')
    const completed = messages.locator('.ambio-turn[data-state="answered"]').first()
    const worked = completed.locator('.ambio-turn__fold > summary')
    await expect(worked).toHaveText(/Worked for .+, 1 step/)
    if (!await completed.locator('.ambio-turn__fold').evaluate(details => (details as HTMLDetailsElement).open)) await worked.click()
    await expect(completed.locator('.ambio-turn__work > li[data-kind="tool"] .ambio-turn__tool')).toContainText('app.ts')
    await expect(completed.locator('.ambio-turn__steps-toggle')).toHaveCount(0)
    await expect(completed.getByText('Your UI depends on Storage.', { exact: true })).toHaveCount(1)
    await expect(inbox.getByText('Recent file activity', { exact: true })).toHaveCount(0)
    await inbox.getByRole('button', { name: 'Close agent inbox' }).click()
    await page.evaluate(filePath => {
      const store = (window as unknown as { __ambioGraphStore: typeof import('../../src/renderer/store/graphStore').useGraphStore }).__ambioGraphStore.getState()
      const file = { ...store.files[0], id: 'disk-only-add', path: filePath, relPath: 'disk-only.ts', systemId: null }
      store.applyDbPatch({ type: 'file:updated', payload: { file, change: 'created', animate: true } })
    }, path.join(fs.realpathSync(root), 'disk-only.ts'))
    const unsorted = page.getByRole('button', { name: 'Unsorted files' })
    await expect(unsorted).toHaveAttribute('data-arriving', 'true')
    await unsorted.click()
    const bin = page.locator('[data-bin-window]')
    await expect(bin.locator('.react-flow__node[data-id="disk-only-add"]')).toBeAttached()
    await bin.getByRole('button', { name: /Close/ }).click()
    await page.getByRole('button', { name: /^Message agent/ }).click()
    // The conversation keeps its agent: the control's Agent row names it instead of listing agents.
    await setup.open()
    await expect(setup.panel.getByRole('button', { name: 'Client: Ambio chat' })).toContainText('Kept for this conversation')
    await expect(setup.panel.getByText('My local test service', { exact: true })).toBeVisible()
    await expect(setup.panel.getByRole('button', { name: /^Connection / })).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('composer-client-connection.png') })
    await setup.close()
    await expect(inbox.locator('.ambio-chat__status')).toHaveCount(0)
    await composer.fill('What should we change next?')
    await inbox.getByRole('button', { name: 'Send to Ambio chat' }).click()
    const latestCachedText = () => page.evaluate(async () => {
      const [session] = await window.ambio.chatConversations('demo')
      if (!session) return ''
      return (await window.ambio.cachedChat(session.id)).messages.at(-1)?.parts.map(part => part.text).join('\n') ?? ''
    })
    await expect.poll(latestCachedText, { timeout: 30000 }).toContain('Considering the next change.')
    await expect(messages.getByText('Considering the next change.')).toHaveCount(0)
    await expect(messages.locator('.ambio-turn[data-state="working"] .ambio-turn__fold')).toHaveJSProperty('open', true)
    await composer.fill('Send after the current reply.')
    await inbox.getByRole('button', { name: 'Queue next message' }).click()
    const queue = inbox.getByRole('list', { name: 'Queued messages' })
    await expect(queue).toContainText('Send after the current reply.')
    const sent = (text: string) => requests.filter(request => JSON.stringify(request.messages.filter((message: { role: string }) => message.role === 'user').at(-1)).includes(text))
    expect(sent('Send after the current reply.')).toHaveLength(0)
    finishHeldTurn!()
    const later = messages.locator('article').filter({ hasText: 'Send after the current reply.' })
    await expect(later.getByText('Your UI depends on Storage.')).toBeVisible({ timeout: 30000 })
    expect(sent('Send after the current reply.')).toHaveLength(1)
    await expect(queue).toHaveCount(0)
    await expect(inbox.getByRole('button', { name: 'Stop', exact: true })).toHaveCount(0)

    // Ambio chat interrupts the current request before it submits the correction.
    await composer.fill('Hold a partial reply.')
    await inbox.getByRole('button', { name: 'Send to Ambio chat' }).click()
    await expect.poll(latestCachedText, { timeout: 30000 }).toContain('This partial reply should stay.')
    await expect(messages.getByText('This partial reply should stay.')).toHaveCount(0)
    await composer.fill('Start a different approach now.')
    await inbox.getByRole('button', { name: 'Queue next message' }).click()
    await queue.getByRole('button', { name: 'Steer now', exact: true }).click()
    await expect(messages.locator('.ambio-turn[data-state="stopped"]')).toContainText('This partial reply should stay.')
    await expect(messages.locator('article').filter({ hasText: 'Start a different approach now.' }).getByText('Your UI depends on Storage.')).toBeVisible({ timeout: 30000 })
    await expect(inbox.locator('.ambio-chat__status')).toHaveCount(0)
    expect(requests.some(request => JSON.stringify(request.messages).includes('Explain this architecture.'))).toBe(true)
    const profiles = await page.evaluate(() => window.ambio.chatProviders())
    expect(JSON.stringify(profiles)).not.toContain('fixture-ui-key')
    await page.screenshot({ path: 'test-results/integrated-agent-chat.png' })
    // A new conversation can go to any agent again.
    await inbox.getByRole('button', { name: 'New conversation' }).click()
    await destination.open()
    await expect(destination.group('Built into Ambio')).toHaveText(['Ambio chat'])
    await destination.close()
    await pickConnection('ChatGPT')
    await expect(setup.trigger).toHaveAccessibleName('Client and model: Ambio chat, other-alternate')
    await inbox.getByRole('button', { name: /^Conversation:/ }).click()
    await inbox.getByRole('menuitemradio', { name: /Explain this architecture/ }).click()
    await expect(setup.trigger).toHaveAccessibleName('Client and model: Ambio chat, fixture-model')
    await app.close(); app = await launch(); page = await appWindow(app)
    await routeArchd(page)
    await page.getByRole('button', { name: /^Message agent/ }).click()
    // The latest conversation opens where it was left, history included.
    await expect(page.getByLabel('Messages')).toContainText('What should we change next?', { timeout: 30000 })
    await expect(page.getByLabel('Messages')).toContainText('Your UI depends on Storage.')
    await expect(page.locator('.ambio-turn[data-state="stopped"]')).toContainText('This partial reply should stay.')
    await page.getByRole('button', { name: /^Conversation:/ }).click()
    const conversationRow = page.locator('.ambio-inbox__conversation-row').filter({ hasText: 'Explain this architecture.' })
    await expect(conversationRow).toBeVisible()
    await conversationRow.getByLabel('Actions for Explain this architecture.').click()
    await conversationRow.getByRole('button', { name: 'Delete conversation', exact: true }).click()
    await conversationRow.getByRole('button', { name: 'Delete', exact: true }).click()
    await expect(conversationRow).toHaveCount(0)
    await expect(page.getByLabel('Messages')).not.toContainText('What should we change next?')
    await page.reload()
    await page.getByRole('button', { name: /^Message agent/ }).click()
    await expect(page.getByLabel('Messages')).not.toContainText('Explain this architecture.')
  } finally { await app.close(); service.closeAllConnections(); service.close(); archd.closeAllConnections(); archd.close(); fs.rmSync(home, { recursive: true, force: true }) }
})
