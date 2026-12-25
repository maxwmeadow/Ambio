/**
 * The key each paired computer seals its notifications with. The notification
 * extension reads them while the app is closed (targets/alerts), so they are
 * kept in its Keychain group and not with the app's own items.
 */
import Constants from 'expo-constants'
import { getRandomBytes } from 'expo-crypto'
import * as SecureStore from 'expo-secure-store'
import { toBase64 } from './encoding'

const ITEM = 'ambio.alert-keys'
const keychain: SecureStore.SecureStoreOptions = {
  keychainAccessible: SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY,
  accessGroup: Constants.expoConfig?.extra?.alertKeys as string,
}

let kept: Record<string, string> | undefined
let work: Promise<unknown> = Promise.resolve()

/** A key for each of these computers, and for no other. */
export function alertKeys(hostIds: readonly string[]): Promise<Record<string, string>> {
  const next = work.then(async () => {
    kept ??= JSON.parse(await SecureStore.getItemAsync(ITEM, keychain) ?? '{}') as Record<string, string>
    const keys = Object.fromEntries(hostIds.map(id => [id, kept![id] ?? toBase64(getRandomBytes(32))]))
    if (JSON.stringify(keys) !== JSON.stringify(kept)) await SecureStore.setItemAsync(ITEM, JSON.stringify(keys), keychain)
    return kept = keys
  })
  work = next.catch(() => {})
  return next
}
