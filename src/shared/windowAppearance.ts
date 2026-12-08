// These colors are needed before the renderer bundles load. Electron uses
// them for its native backing paint and Vite includes them in the boot page.
export const windowAppearance = {
  light: {
    background: '#f1efe7',
    titleBar: '#26332f',
    titleBarCenter: '#2d3b37',
    titleBarInk: '#f2f1eb',
    dimmedTitleBar: '#18201e',
    dimmedTitleBarInk: '#6e706d',
  },
  dark: {
    background: '#151517',
    titleBar: '#141416',
    titleBarCenter: '#18181a',
    titleBarInk: '#ebebee',
    dimmedTitleBar: '#100f11',
    dimmedTitleBarInk: '#777580',
  },
} as const
