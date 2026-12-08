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
    // appearance.css's --dark-surface-raised and --dark-surface.
    background: '#1f1f1f',
    titleBar: '#181818',
    titleBarCenter: '#1f1f1f',
    titleBarInk: '#e4e4e4',
    // The title bar and ink under the tour's dimming.
    dimmedTitleBar: '#0e0e0e',
    dimmedTitleBarInk: '#6f6f6f',
  },
} as const
