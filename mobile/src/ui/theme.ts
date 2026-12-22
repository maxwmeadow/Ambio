/** Ambio's light and graphite surfaces and teal interactive colour. */
import { Platform, useColorScheme } from 'react-native'

const light = {
  background: '#f5f5ef', chat: '#ffffff', surface: '#ebefe9', raised: '#fffefa', ink: '#163632', muted: '#50635c', faint: '#586b64', line: '#d9dfd9',
  accent: '#164f45', accentSoft: '#e1efe9', onAccent: '#ffffff', code: '#e8eeea',
  warning: '#8a5a12', warningSurface: '#f6ead2', danger: '#824139', dangerSurface: '#f4e4df', success: '#2f6b3d', successSurface: '#dfeedd',
  found: '#f2dc9b', onFound: '#163632', foundHere: '#e4b94f', onFoundHere: '#163632',
}
const dark: typeof light = {
  background: '#101615', chat: '#101615', surface: '#1b2320', raised: '#1d2624', ink: '#ecf2ee', muted: '#a4b4ad', faint: '#98aaa2', line: '#35453d',
  accent: '#9de3cd', accentSoft: '#273e36', onAccent: '#12241e', code: '#2b3731',
  warning: '#e0b35c', warningSurface: '#34291a', danger: '#e39a8f', dangerSurface: '#3a2421', success: '#8cc79a', successSurface: '#1f2f23',
  found: '#5f4d22', onFound: '#ecf2ee', foundHere: '#e0b35c', onFoundHere: '#171b19',
}

export type Palette = typeof light

export function usePalette(): Palette {
  return useColorScheme() === 'dark' ? dark : light
}

/** The monospace face for code, paths and commands. */
export const mono = Platform.select({ ios: 'Menlo', default: 'monospace' })

/** Type sizes, so every screen reads at the same scale. */
export const type = {
  display: { fontSize: 36, fontWeight: '700' as const, letterSpacing: -1.6 },
  title: { fontSize: 28, fontWeight: '700' as const, letterSpacing: -0.4 },
  heading: { fontSize: 17, fontWeight: '600' as const },
  body: { fontSize: 16, lineHeight: 23 },
  small: { fontSize: 14, lineHeight: 19 },
  caption: { fontSize: 12, fontWeight: '600' as const, letterSpacing: 0.5, textTransform: 'uppercase' as const },
}
