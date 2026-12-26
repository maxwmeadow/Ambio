import { _electron as electron, expect, test } from '@playwright/test'
import fs from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { appWindow } from './appWindow'
import { agentMenu, agentSetup, skipAgentGuides } from './agentGuides'

/**
 * Settings → Teams: making a team is one row per role, one menu per agent,
 * backups under it and the rarely changed options folded away. Every choice
 * is Ambio's own menu, never the operating system's list.
 */
test('a team is set up from Settings with Ambio\'s own menus, saved, edited and deleted', async () => {
  test.setTimeout(120_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-team-settings-'))
  const root = path.join(home, 'project')
  const bin = path.join(home, 'bin')
  fs.mkdirSync(root); fs.mkdirSync(bin); fs.mkdirSync(path.join(home, '.ambio'))
  fs.writeFileSync(path.join(home, '.ambio', 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Team fixture', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  // A stand-in Claude Code, so one client is installed to choose.
  const agent = fs.readFileSync(path.join(__dirname, 'fixtures', 'claude-team-agent.cjs'), 'utf8')
  const script = path.join(bin, 'node_modules', '@anthropic-ai', 'claude-code', 'cli.js')
  fs.mkdirSync(path.dirname(script), { recursive: true }); fs.writeFileSync(script, agent)
  if (process.platform !== 'win32') fs.writeFileSync(path.join(bin, 'claude'), `#!${process.execPath}\n${agent}`, { mode: 0o755 })
  const { ELECTRON_RUN_AS_NODE: _node, ...env } = process.env
  const launchPath = process.platform === 'win32' ? [bin, path.join(process.env.SystemRoot ?? 'C:/Windows', 'System32')].join(path.delimiter) : bin
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({
    args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
    env: { ...env, HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile, PATH: launchPath, AMBIO_E2E: '1', AMBIO_E2E_AGENTS: '1' },
  })
  try {
    const page = await appWindow(app)
    await page.waitForURL(/e2e=1/)
    await page.setViewportSize({ width: 1300, height: 960 })
    await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    const sections = settings.getByRole('navigation', { name: 'Settings sections' })

    // Every choice in Settings opens Ambio's own list.
    await expect(settings.getByRole('combobox', { name: 'Open files in' })).toContainText('Automatic')
    await expect(settings.locator('select')).toHaveCount(0)
    await sections.getByRole('button', { name: 'Appearance', exact: true }).click()
    await settings.getByRole('combobox', { name: 'Reduce motion' }).click()
    await page.getByRole('listbox', { name: 'Reduce motion' }).getByRole('option', { name: 'Always' }).click()
    await expect(settings.getByRole('combobox', { name: 'Reduce motion' })).toContainText('Always')
    await expect(settings.locator('select')).toHaveCount(0)

    // Continuing after a usage reset is a switch, on unless turned off.
    await sections.getByRole('button', { name: 'Agents', exact: true }).click()
    const resume = settings.getByRole('switch', { name: /Continue after a usage reset/ })
    await expect(resume).toBeChecked()
    await expect(settings.locator('select')).toHaveCount(0)
    await resume.scrollIntoViewIfNeeded()
    await page.screenshot({ path: test.info().outputPath('agents-usage-switch.png') })

    // An Ambio chat connection, so a team can mix it in.
    await page.evaluate(async () => {
      await window.ambio.saveChatProvider({ name: 'Local models', kind: 'compatible', baseUrl: 'http://127.0.0.1:9/v1', model: 'model-a', models: ['model-b'], apiKey: 'test' })
      window.dispatchEvent(new Event('ambio:chat-providers-changed'))
    })

    await sections.getByRole('button', { name: 'Teams', exact: true }).click()
    // No teams yet: a picture of one, what each part does, and one button.
    await expect(settings.getByRole('heading', { name: 'Put your agents on one team' })).toBeVisible()
    await expect(settings.locator('.ambio-teams__diagram img')).toHaveCount(3)
    await page.screenshot({ path: test.info().outputPath('teams-empty.png') })
    await settings.getByRole('button', { name: 'New team', exact: true }).click()

    // A name is suggested from the lineup; the person need not type one.
    const name = settings.getByRole('textbox', { name: 'Team name' })
    await expect(name).toHaveAttribute('placeholder', /plans, .* builds$/)
    const lineup = settings.getByRole('list', { name: 'Who does what' })
    await expect(lineup.getByText('Lead', { exact: true })).toBeVisible()
    await expect(lineup.getByText('Executor', { exact: true })).toBeVisible()

    // An agent is chosen as in the message box: client (with its mark), model, thinking.
    const client = settings.getByRole('combobox', { name: 'Client for Lead' })
    await expect(client).toContainText('Claude Code')
    await expect(client.locator('img')).toHaveCount(1)
    await client.click()
    const clients = page.getByRole('listbox', { name: 'Client for Lead' })
    await expect(clients.getByRole('option', { name: 'Claude Code' }).locator('img')).toHaveCount(1)
    await expect(clients.getByRole('option', { name: 'Ambio chat' })).toBeVisible()
    // Clients go by their full names, and those not on this computer are listed too.
    await expect(client).toContainText('Claude Code CLI')
    await expect(clients.getByRole('option', { name: /^Codex CLI/ })).toContainText('Set up')
    await expect(clients.getByText('Not found on this computer')).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('teams-client-menu.png') })
    await page.keyboard.press('Escape')
    await expect(clients).toHaveCount(0)
    await expect(client).toBeFocused()

    const model = settings.getByRole('combobox', { name: 'Model for Lead' })
    await model.click()
    const models = page.getByRole('listbox', { name: 'Model for Lead' })
    await expect(models.getByRole('option').first()).toHaveText('Default model')
    const second = models.getByRole('option').nth(1)
    const chosen = (await second.textContent())!.trim()
    await second.click()
    await expect(model).toContainText(chosen)
    // The lead's menus share one line.
    const lineOf = async (label: string) => (await settings.getByRole('combobox', { name: label }).boundingBox())!.y
    expect(await lineOf('Model for Lead')).toBe(await lineOf('Client for Lead'))
    if (await settings.getByRole('combobox', { name: 'Thinking for Lead' }).count()) expect(await lineOf('Thinking for Lead')).toBe(await lineOf('Client for Lead'))
    await page.screenshot({ path: test.info().outputPath('teams-lead.png') })

    // A backup goes under the agent it stands in for; this one is Ambio chat on a connection.
    await lineup.getByRole('listitem').filter({ hasText: 'Executor' }).getByRole('button', { name: '+ Backup' }).click()
    const backup = settings.getByRole('combobox', { name: 'Client for Executor backup 1' })
    await backup.click()
    await page.getByRole('listbox', { name: 'Client for Executor backup 1' }).getByRole('option', { name: 'Ambio chat' }).click()
    await expect(settings.getByRole('combobox', { name: 'Connection for Executor backup 1' })).toContainText('Local models')
    await expect(settings.getByRole('combobox', { name: 'Model for Executor backup 1' })).toContainText('model-a')
    expect(await lineOf('Connection for Executor backup 1')).toBe(await lineOf('Client for Executor backup 1'))
    expect(await lineOf('Model for Executor backup 1')).toBe(await lineOf('Client for Executor backup 1'))
    await expect(lineup.getByText('then', { exact: true })).toHaveCount(1)
    await settings.getByRole('button', { name: '+ Reviewer' }).click()
    await expect(settings.getByRole('combobox', { name: 'Client for Reviewer' })).toBeVisible()

    // A client not on this computer opens its setup in Agents; the team waits in Teams.
    await settings.getByRole('combobox', { name: 'Client for Reviewer' }).click()
    await page.getByRole('listbox', { name: 'Client for Reviewer' }).getByRole('option', { name: /^Codex CLI/ }).click()
    const setup = settings.getByRole('region', { name: 'Codex', exact: true })
    await expect(setup).toBeVisible()
    await expect(setup).toContainText('Codex')
    // The first scan's results redraw the client's card: let it land first.
    await expect(settings.getByRole('button', { name: 'Check again', exact: true }).first()).toBeEnabled()
    await setup.scrollIntoViewIfNeeded()
    await page.screenshot({ path: test.info().outputPath('agents-setup.png') })
    await sections.getByRole('button', { name: 'Teams', exact: true }).click()
    await expect(settings.getByRole('combobox', { name: 'Client for Reviewer' })).toContainText('Claude Code CLI')
    await expect(settings.getByRole('combobox', { name: 'Client for Executor backup 1' })).toContainText('Ambio chat')

    const reviewer = lineup.getByRole('listitem').filter({ has: page.getByText('Reviewer', { exact: true }) })
    await reviewer.getByText('Edit role', { exact: true }).click()
    await reviewer.getByRole('textbox', { name: 'Role name' }).fill('Architecture Reviewer')
    await lineup.getByRole('listitem').filter({ has: page.getByText('Architecture Reviewer', { exact: true }) }).getByText('Edit role', { exact: true }).click()
    const leadMessage = 'Review the plan before delegating.'
    await lineup.getByText('Edit lead message', { exact: true }).click()
    await lineup.getByRole('textbox', { name: 'Lead message' }).fill(leadMessage)
    await lineup.getByText('Edit lead message', { exact: true }).click()
    const customName = 'Migration Reviewer (SQL)'
    const customMessage = 'Check rolling deployment risks.\nReport findings without editing.'
    await settings.getByRole('button', { name: '+ Custom role' }).click()
    await expect(lineup.getByRole('textbox', { name: 'Role name' })).toBeFocused()
    await lineup.getByRole('textbox', { name: 'Role name' }).fill(customName)
    await lineup.getByRole('textbox', { name: 'Role message' }).fill(customMessage)
    const custom = lineup.getByRole('listitem').filter({ has: page.getByText(customName, { exact: true }) })
    await custom.getByRole('button', { name: '+ Backup' }).click()
    await expect(custom.getByRole('combobox', { name: `Client for ${customName} backup 1` })).toContainText('Claude Code CLI')

    // The options most teams never change are folded away, and are plain buttons.
    await expect(settings.getByRole('radiogroup', { name: 'Where tasks work' })).toBeHidden()
    await settings.getByText('Options', { exact: true }).click()
    await settings.getByRole('radiogroup', { name: 'Where tasks work' }).getByRole('radio', { name: 'Own worktree' }).click()
    await settings.getByRole('radiogroup', { name: 'Tasks at once' }).getByRole('radio', { name: '2' }).click()
    await expect(settings.getByRole('radio', { name: 'Own worktree' })).toHaveAttribute('aria-checked', 'true')
    await expect(settings.locator('select')).toHaveCount(0)
    await page.screenshot({ path: test.info().outputPath('teams-editor.png') })

    await settings.getByRole('button', { name: 'Save team' }).click()
    // A saved team reads as a lineup: the lead, then each role, each with its mark and model.
    const saved = settings.getByRole('list', { name: 'Saved teams' }).getByRole('listitem').first()
    await expect(saved).toContainText(chosen)
    await expect(saved).toContainText('Architecture Reviewer')
    await expect(saved).toContainText(customName)
    await expect(saved).toContainText('Backup')
    await expect(saved).toContainText('model-a')
    await expect(saved.locator('img').first()).toBeVisible()
    await page.screenshot({ path: test.info().outputPath('teams-saved.png') })
    const stored = JSON.parse(fs.readFileSync(path.join(home, '.ambio', 'teams.json'), 'utf8')).teams[0]
    expect(stored.name).toMatch(/plans, .* builds$/)
    expect(stored.lead[0].model).toBeTruthy()
    expect(stored.roles.map((role: { id: string }) => role.id)).toEqual(['executor', 'reviewer', 'custom-1'])
    expect(stored.roles[1].name).toBe('Architecture Reviewer')
    expect(stored.roles[2]).toMatchObject({ name: customName, purpose: customMessage })
    expect(stored.roles[2].candidates).toHaveLength(2)
    expect(stored.roles[0].candidates).toHaveLength(2)
    expect(stored.roles[0].candidates[1]).toMatchObject({ client: 'ambio-chat' })
    expect(stored.roles[0].candidates[1].connection).toBeTruthy()
    expect(stored).toMatchObject({ maxChildren: 2, isolation: 'worktree', leadInstructions: leadMessage })

    // A suggested name follows the lineup when the team is edited; a typed one stays.
    const nameSaved = () => JSON.parse(fs.readFileSync(path.join(home, '.ambio', 'teams.json'), 'utf8')).teams[0].name as string
    await saved.getByRole('button', { name: /^Edit / }).click()
    await model.click()
    await models.getByRole('option').first().click()
    await expect(name).toHaveValue(/^Claude Code CLI plans/)
    await settings.getByRole('button', { name: 'Save team' }).click()
    await expect.poll(nameSaved).toMatch(/^Claude Code CLI plans/)
    await saved.getByRole('button', { name: /^Edit / }).click()
    await name.fill('Mine')
    await model.click()
    await models.getByRole('option').nth(1).click()
    await expect(name).toHaveValue('Mine')
    await settings.getByRole('button', { name: 'Save team' }).click()
    await expect.poll(nameSaved).toBe('Mine')
    // A typed name stays the person's the next time too, and a cleared one is Ambio's to give again.
    await saved.getByRole('button', { name: /^Edit / }).click()
    await model.click()
    await models.getByRole('option').first().click()
    await expect(name).toHaveValue('Mine')
    await name.fill('')
    await settings.getByRole('button', { name: 'Save team' }).click()
    await expect.poll(nameSaved).toMatch(/^Claude Code CLI plans/)
    // A name an older Ambio gave, about a version since replaced, follows too.
    await page.evaluate(async () => { const [team] = await window.ambio.listTeams(); const { autoName, ...old } = team; await window.ambio.saveTeam({ ...old, name: 'Claude 2 plans, Claude 1 Instant builds' }) })
    await expect.poll(nameSaved).toMatch(/^Claude 2 plans/)
    await saved.getByRole('button', { name: /^Edit / }).click()
    await model.click()
    await models.getByRole('option').nth(1).click()
    await expect(name).toHaveValue(stored.name)
    await page.screenshot({ path: test.info().outputPath('team-name-follows.png') })
    await settings.getByRole('button', { name: 'Save team' }).click()
    await expect.poll(nameSaved).toBe(stored.name)

    // Deleting asks in Ambio's own dialog.
    await saved.getByRole('button', { name: /^Edit / }).click()
    await lineup.getByText('Edit lead message', { exact: true }).click()
    await expect(lineup.getByRole('textbox', { name: 'Lead message' })).toHaveValue(leadMessage)
    await custom.getByText('Edit role', { exact: true }).click()
    await expect(custom.getByRole('textbox', { name: 'Role message' })).toHaveValue(customMessage)
    await settings.getByRole('button', { name: 'Delete', exact: true }).click()
    await page.getByRole('button', { name: 'Delete team', exact: true }).click()
    await expect(settings.getByRole('heading', { name: 'Put your agents on one team' })).toBeVisible()
    expect(JSON.parse(fs.readFileSync(path.join(home, '.ambio', 'teams.json'), 'utf8')).teams).toEqual([])
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})

test('refreshing Antigravity models in Message Agent or Teams updates both pickers', async () => {
  test.setTimeout(90_000)
  const home = fs.mkdtempSync(path.join(os.tmpdir(), 'ambio-team-models-'))
  const root = path.join(home, 'project')
  const config = path.join(home, '.ambio')
  const modelFile = path.join(home, 'models.txt')
  fs.mkdirSync(root); fs.mkdirSync(config)
  fs.writeFileSync(modelFile, '')
  fs.writeFileSync(path.join(config, 'projects.json'), JSON.stringify([{ id: 'demo', name: 'Model fixture', rootPath: root, ignoredPaths: [], createdAt: 1 }]))
  fs.writeFileSync(path.join(config, 'agent-executable-overrides.json'), JSON.stringify({ 'antigravity-cli': path.resolve(__dirname, 'fixtures', 'antigravity-agent.cjs') }))
  const env = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(ELECTRON_RUN_AS_NODE|PATH)$/i.test(name)))
  const windowsProfile = process.platform === 'win32' ? { APPDATA: path.join(home, 'AppData', 'Roaming'), LOCALAPPDATA: path.join(home, 'AppData', 'Local') } : {}
  for (const dir of Object.values(windowsProfile)) fs.mkdirSync(dir, { recursive: true })
  const app = await electron.launch({
    args: ['.', ...(process.env.AMBIO_HEADLESS_E2E === '1' && process.platform === 'linux' ? ['--no-sandbox', '--ozone-platform=headless'] : [])],
    env: { ...env, PATH: path.dirname(process.execPath), HOME: home, USERPROFILE: home, XDG_CONFIG_HOME: path.join(home, '.config'), ...windowsProfile,
      AMBIO_E2E: '1', AMBIO_E2E_AGENTS: '1', AMBIO_AGY_FIXTURE_MODEL_LIST: modelFile },
  })
  try {
    const page = await app.firstWindow()
    await page.waitForURL(/e2e=1/)
    await page.setViewportSize({ width: 1300, height: 960 })
    await skipAgentGuides(page)
    const settings = page.getByRole('dialog', { name: 'Settings', exact: true })
    const openTeams = async () => {
      await page.keyboard.press(process.platform === 'darwin' ? 'Meta+Comma' : 'Control+Comma')
      await settings.getByRole('navigation', { name: 'Settings sections' }).getByRole('button', { name: 'Teams', exact: true }).click()
    }
    await openTeams()
    await settings.getByRole('button', { name: 'New team', exact: true }).click()
    const leadClient = settings.getByRole('combobox', { name: 'Client for Lead' })
    await leadClient.click()
    await page.getByRole('listbox', { name: 'Client for Lead' }).getByRole('option', { name: 'Antigravity CLI' }).click()
    const lead = settings.getByRole('combobox', { name: 'Model for Lead' })
    const leadModels = page.getByRole('listbox', { name: 'Model for Lead' })
    await lead.click()
    await expect(leadModels.getByRole('option')).toHaveText(['Default model'])
    await expect(page.getByRole('alert').filter({ hasText: 'Could not read Antigravity' })).toBeVisible({ timeout: 20_000 })
    await page.keyboard.press('Escape')
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()

    await page.getByRole('button', { name: /^Message agent/ }).click()
    const panel = page.getByRole('complementary', { name: 'Agent inbox' })
    await agentMenu(panel).choose('antigravity-cli')
    const setup = agentSetup(panel)
    await setup.openModels()
    fs.writeFileSync(modelFile, 'first-update\tFirst Update\n')
    await setup.panel.getByRole('button', { name: 'Refresh models', exact: true }).click()
    await expect(setup.models.getByRole('menuitemradio', { name: 'First Update' })).toBeVisible({ timeout: 20_000 })
    await setup.close()

    await openTeams()
    await lead.click()
    await leadModels.getByRole('option', { name: 'First Update' }).click()
    await lead.click()
    const refresh = page.getByRole('button', { name: 'Refresh models', exact: true })
    await lead.press('Tab')
    await expect(refresh).toBeFocused()
    fs.writeFileSync(modelFile, '')
    await refresh.press('Enter')
    await expect(page.getByRole('alert').filter({ hasText: 'Could not read Antigravity' })).toBeVisible({ timeout: 20_000 })
    await expect(leadModels.getByRole('option', { name: 'First Update' })).toHaveAttribute('aria-selected', 'true')
    fs.writeFileSync(modelFile, 'first-update\tFirst Update\nsecond-update\tSecond Update\n')
    await refresh.press('Enter')
    await expect(leadModels.getByRole('option', { name: 'Second Update' })).toBeVisible({ timeout: 20_000 })
    await expect(leadModels.getByRole('option', { name: 'First Update' })).toHaveAttribute('aria-selected', 'true')
    await refresh.press('Escape')
    await expect(lead).toBeFocused()
    await page.keyboard.press('Escape')
    await expect(settings).toBeHidden()
    await setup.openModels()
    await expect(setup.models.getByRole('menuitemradio', { name: 'Second Update' })).toBeVisible()
  } finally {
    await app.close()
    fs.rmSync(home, { recursive: true, force: true })
  }
})
