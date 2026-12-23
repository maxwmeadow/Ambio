import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { readFileSync } from 'node:fs'
import { createRequire } from 'node:module'
import { dirname, resolve, sep } from 'node:path'
import { searchForWorkspaceRoot, type Plugin } from 'vite'
import { brandIcons } from './scripts/brand-icons'
import { windowAppearance } from './src/shared/windowAppearance'

const rendererRoot = resolve(__dirname, 'src/renderer')
const requireFromRenderer = createRequire(resolve(rendererRoot, 'index.html'))
const fontPackages = ['@fontsource/ibm-plex-sans', '@fontsource/jetbrains-mono', 'katex']

// Content Security Policy for the packaged renderer. The page may only run
// its own scripts (plus the WebAssembly the code highlighter uses), talk to
// archd on loopback, and load nothing from the internet. Videos agents link
// play from disk through Ambio's own media scheme (electron/mediaProtocol.ts,
// LOCAL_MEDIA_SCHEME in src/shared/agentMessageFormat.ts). Development keeps
// Vite's inline scripts working by applying this to builds only.
export const RENDERER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "media-src 'self' ambio-media:",
  "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

function bootAppearance(): Plugin {
  const { light, dark } = windowAppearance
  return {
    name: 'ambio-boot-appearance',
    transformIndexHtml: () => [{
      tag: 'style',
      injectTo: 'head-prepend',
      children: `:root {
        color-scheme: light dark;
        --window-background: light-dark(${light.background}, ${dark.background});
        --window-titlebar: light-dark(${light.titleBar}, ${dark.titleBar});
        --window-titlebar-center: light-dark(${light.titleBarCenter}, ${dark.titleBarCenter});
        --window-titlebar-ink: light-dark(${light.titleBarInk}, ${dark.titleBarInk});
      }`,
    }],
  }
}

function contentSecurityPolicy(): Plugin {
  return {
    name: 'ambio-content-security-policy',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace('<head>', `<head>\n  <meta http-equiv="Content-Security-Policy" content="${RENDERER_CSP}" />`)
    },
  }
}

// Inline bundled client and brand mark SVGs as data URLs in both dev and build
// so navigating to agent setup never triggers per-icon HTTP or file reads.
function inlineConnectorIcons(): Plugin {
  const connectorsDir = resolve(rendererRoot, 'assets/connectors')
  const brandingDir = resolve(rendererRoot, 'assets/branding')
  const isInlinedMark = (filePath: string) => {
    const normalized = resolve(filePath)
    if (!normalized.endsWith('.svg')) return false
    return normalized.startsWith(`${connectorsDir}${sep}`)
      || normalized === resolve(brandingDir, 'mark.svg')
      || normalized === resolve(brandingDir, 'mark-reversed.svg')
  }
  return {
    name: 'ambio-inline-connector-icons',
    enforce: 'pre',
    load(id) {
      if (id.includes('?') || id.startsWith('\0')) return null
      if (!isInlinedMark(id)) return null
      this.addWatchFile(id)
      const svg = readFileSync(id, 'utf8').trim()
      const dataUri = `data:image/svg+xml;base64,${Buffer.from(svg, 'utf8').toString('base64')}`
      return `export default ${JSON.stringify(dataUri)}`
    },
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'electron/main.ts'),
          scopeWorker: resolve(__dirname, 'electron/scopeWorker.ts'),
        }
      }
    },
    resolve: {
      alias: { '@shared': resolve(__dirname, 'src/shared') }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin()],
    build: {
      rollupOptions: {
        input: { index: resolve(__dirname, 'electron/preload.ts'), browserPage: resolve(__dirname, 'electron/browserPagePreload.ts') }
      }
    }
  },
  renderer: {
    root: rendererRoot,
    server: {
      fs: {
        allow: [
          searchForWorkspaceRoot(rendererRoot),
          // Worktrees can resolve font URLs through a shared node_modules outside the workspace.
          ...fontPackages.map((name) => dirname(requireFromRenderer.resolve(`${name}/package.json`))),
        ],
      },
    },
    worker: { format: 'es' },
    plugins: [react(), bootAppearance(), contentSecurityPolicy(), inlineConnectorIcons(), brandIcons(resolve(__dirname, 'archd-go/internal/registry/services'))],
    resolve: {
      alias: {
        '@renderer': resolve(__dirname, 'src/renderer'),
        '@shared': resolve(__dirname, 'src/shared')
      }
    },
    build: {
      rollupOptions: {
        input: { index: resolve(rendererRoot, 'index.html') }
      }
    }
  }
})
