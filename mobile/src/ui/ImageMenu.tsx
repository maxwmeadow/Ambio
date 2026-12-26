import { createContext, useContext, useRef, useState } from 'react'
import { Alert, type GestureResponderEvent, type ViewInstance } from 'react-native'
import * as Clipboard from 'expo-clipboard'
import { randomUUID } from 'expo-crypto'
import { Directory, File, Paths } from 'expo-file-system'
import { tap, tick } from './feedback'
import { ActionMenu, type MenuAction, type MenuAnchor } from './NavigationBar'

/** Adds an image already in the conversation to the message being written; undefined where a message takes none. */
export const AttachImage = createContext<((image: { uri: string; name: string; type?: string }) => void) | undefined>(undefined)

/** A shown image as a file on this phone: a reply's comes as its data, a sent one is a file, one on the web is fetched. */
async function imageFile(uri: string, name: string): Promise<{ file: File; type?: string }> {
  if (uri.startsWith('file:')) return { file: new File(uri) }
  const folder = new Directory(Paths.cache, 'image-' + randomUUID())
  folder.create()
  const file = new File(folder, name.replace(/[^\p{L}\p{N} ._()-]/gu, '_').slice(-100).replace(/^[. ]+|[. ]+$/g, '') || 'image')
  const data = /^data:([^;,]+);base64,/.exec(uri)
  if (!data) return { file: await File.downloadFileAsync(uri, file) }
  await file.write(uri.slice(data[0].length), { encoding: 'base64' })
  return { file, type: data[1] }
}

/** What holding an image offers: copy it, put it in the message, or share it. */
export function useImageMenu(uri: string | undefined, name: string) {
  const attach = useContext(AttachImage)
  const image = useRef<ViewInstance>(null)
  const [anchor, setAnchor] = useState<MenuAnchor>()
  const from = async (failure: string, act: (found: { file: File; type?: string }) => unknown) => {
    try { await act(await imageFile(uri!, name)) } catch { Alert.alert(failure) }
  }
  const actions: MenuAction[] = [
    { label: 'Copy image', icon: 'copy', onPress: () => { void from('Couldn’t copy the image', async ({ file }) => { await Clipboard.setImageAsync(await file.base64()); tick() }) } },
    ...(attach ? [{ label: 'Add to message', icon: 'attach' as const, onPress: () => { void from('Couldn’t add the image', ({ file, type }) => { attach({ uri: file.uri, name, ...(type ? { type } : {}) }); tick() }) } }] : []),
    { label: 'Share', icon: 'share', onPress: () => { void from('Couldn’t share the image', async ({ file }) => { const { shareAsync } = await import('expo-sharing'); await shareAsync(file.uri) }) } },
  ]
  return {
    ref: image,
    onLongPress: uri ? (event: GestureResponderEvent) => {
      const touch = event.nativeEvent.pageY
      tap()
      image.current?.measureInWindow((_x, y, _width, height) => setAnchor({ top: y, bottom: y + height, touch, edge: 'left' }))
    } : undefined,
    menu: anchor && <ActionMenu anchor={anchor} actions={actions} onDismiss={action => { setAnchor(undefined); action?.onPress() }} />,
  }
}
