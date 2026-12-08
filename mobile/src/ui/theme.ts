/** The app's colours, type and spacing: Ambio's green and paper, light and dark. */
import { Platform, useColorScheme } from 'react-native'

const light = {
  background: '#f1efe8', surface: '#fbfaf6', raised: '#ffffff', ink: '#26332f', muted: '#5f6f67', faint: '#8a968f', line: '#d6d3c8',
  accent: '#244b45', accentSoft: '#dce8e3', onAccent: '#f5f3ed', code: '#e9e6dc',
  warning: '#8a5a12', warningSurface: '#f6ead2', danger: '#824139', dangerSurface: '#f4e4df', success: '#2f6b3d', successSurface: '#dfeedd',
}
const dark: typeof light = {
  background: '#141a18', surface: '#1d2522', raised: '#232c29', ink: '#e8e6df', muted: '#9aa8a1', faint: '#6f7d77', line: '#33403b',
  accent: '#6fb3a6', accentSoft: '#22342f', onAccent: '#0f1513', code: '#28312e',
  warning: '#e0b35c', warningSurface: '#34291a', danger: '#e39a8f', dangerSurface: '#3a2421', success: '#8cc79a', successSurface: '#1f2f23',
}

export type Palette = typeof light

export function usePalette(): Palette {
  return useColorScheme() === 'dark' ? dark : light
}

/** The monospace face for code, paths and commands. */
export const mono = Platform.select({ ios: 'Menlo', default: 'monospace' })

/** Type sizes, so every screen reads at the same scale. */
export const type = {
  title: { fontSize: 28, fontWeight: '700' as const, letterSpacing: -0.4 },
  heading: { fontSize: 17, fontWeight: '600' as const },
  body: { fontSize: 16, lineHeight: 23 },
  small: { fontSize: 14, lineHeight: 19 },
  caption: { fontSize: 12, fontWeight: '600' as const, letterSpacing: 0.5, textTransform: 'uppercase' as const },
}
