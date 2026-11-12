import darkPlus from '@shikijs/themes/dark-plus'
import type { ThemeRegistration } from 'shiki/core'

/**
 * VS Code's Dark Modern inherits Dark+ token colors and replaces its editor
 * surface colors. Previews and the live editor share these token colors.
 */
export const darkModernTheme: ThemeRegistration = {
  ...darkPlus,
  name: 'dark-modern',
  displayName: 'Dark Modern',
  colors: {
    ...darkPlus.colors,
    'editor.background': '#1F1F1F',
    'editor.foreground': '#CCCCCC',
  },
}
