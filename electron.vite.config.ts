import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import react from '@vitejs/plugin-react'
import { createRequire } from 'node:module'
import { dirname, resolve } from 'node:path'
import { searchForWorkspaceRoot, type Plugin } from 'vite'
import { brandIcons } from './scripts/brand-icons'

const rendererRoot = resolve(__dirname, 'src/renderer')
const requireFromRenderer = createRequire(resolve(rendererRoot, 'index.html'))
const fontPackages = ['@fontsource/ibm-plex-sans', '@fontsource/jetbrains-mono', 'katex']

// Content Security Policy for the packaged renderer. The page may only run
// its own scripts (plus the WebAssembly the code highlighter uses), talk to
// archd on loopback, and load nothing from the internet. Development keeps
// Vite's inline scripts working by applying this to builds only.
export const RENDERER_CSP = [
  "default-src 'self'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self' http://127.0.0.1:* ws://127.0.0.1:*",
  "worker-src 'self' blob:",
  "object-src 'none'",
  "frame-src 'none'",
  "base-uri 'none'",
  "form-action 'none'",
].join('; ')

function contentSecurityPolicy(): Plugin {
  return {
    name: 'ambio-content-security-policy',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace('<head>', `<head>\n  <meta http-equiv="Content-Security-Policy" content="${RENDERER_CSP}" />`)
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
        input: { index: resolve(__dirname, 'electron/preload.ts') }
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
    plugins: [react(), contentSecurityPolicy(), brandIcons(resolve(__dirname, 'archd-go/internal/registry/services'))],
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
