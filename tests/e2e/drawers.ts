import { expect, type Locator, type Page } from '@playwright/test'

type MapDrawer = 'Drawings' | 'Sessions' | 'Infrastructure'

/** The buttons at the top of the left drawer on the map: one per list, always there. */
export const drawerButton = (page: Page, name: MapDrawer): Locator => page.locator('.ambio-map-workspace')
  .getByRole('group', { name: 'Left sidebar' }).getByRole('button', { name: new RegExp(`^${name}`) })

export const drawer = (page: Page, name: MapDrawer): Locator => page.getByRole('complementary', { name, exact: true })

export async function openDrawer(page: Page, name: MapDrawer) {
  const button = drawerButton(page, name)
  if (await button.getAttribute('aria-expanded') !== 'true') await button.click()
  await expect(drawer(page, name)).toBeVisible()
  return drawer(page, name)
}

export async function closeDrawer(page: Page) {
  const open = page.locator('.ambio-map-workspace').getByRole('group', { name: 'Left sidebar' }).locator('[aria-expanded="true"]')
  if (await open.count()) await open.click()
  await expect(open).toHaveCount(0)
}

/** A conversation's row in the Sessions list, which it opens. */
export async function sessionRow(page: Page, title: string | RegExp) {
  return (await openDrawer(page, 'Sessions')).locator('.ambio-session-row').filter({ hasText: title })
}

export async function openSession(page: Page, title: string | RegExp) {
  await (await sessionRow(page, title)).locator('.ambio-session-row__open').click()
}

/** Starts an empty conversation the way a person does, from the Sessions list. */
export async function newConversation(page: Page) {
  await (await openDrawer(page, 'Sessions')).getByRole('button', { name: 'New conversation', exact: true }).click()
}

export async function deleteSession(page: Page, title: string | RegExp) {
  await (await sessionRow(page, title)).click({ button: 'right' })
  await page.getByRole('menuitem', { name: 'Delete conversation…' }).click()
  await page.getByRole('alertdialog').getByRole('button', { name: 'Delete conversation', exact: true }).click()
}
