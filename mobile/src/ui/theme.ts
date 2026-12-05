/** The app's colours and spacing: Ambio's green and paper, light and dark. */
import { useColorScheme } from 'react-native'

const light = {
  background: '#f1efe8', surface: '#fbfaf6', ink: '#26332f', muted: '#5f6f67', line: '#d6d3c8',
  accent: '#244b45', onAccent: '#f5f3ed', warning: '#8a5a12', warningSurface: '#f6ead2', danger: '#824139', dangerSurface: '#f4e4df',
}
const dark: typeof light = {
  background: '#141a18', surface: '#1d2522', ink: '#e8e6df', muted: '#9aa8a1', line: '#33403b',
  accent: '#6fb3a6', onAccent: '#0f1513', warning: '#e0b35c', warningSurface: '#34291a', danger: '#e39a8f', dangerSurface: '#3a2421',
}

export type Palette = typeof light

export function usePalette(): Palette {
  return useColorScheme() === 'dark' ? dark : light
}
