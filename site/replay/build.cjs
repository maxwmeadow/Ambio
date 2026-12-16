// Bundle the desktop panel against a read-only, in-memory case. No Electron,
// filesystem, daemon or user workspace is available to the public website.
const { build } = require('esbuild')
const fs = require('node:fs')
const path = require('node:path')
const renderer = path.resolve(__dirname, '../../src/renderer')
const outdir = path.resolve(__dirname, '../public/replay')
const read = file => fs.readFileSync(file, 'utf8').replaceAll('\r\n', '\n')
const modules = path.dirname(path.dirname(require.resolve('react/package.json')))
fs.mkdirSync(outdir, { recursive: true })

const appearance = read(path.join(renderer, 'styles/appearance.css'))
const globalCSS = read(path.join(renderer, 'styles/global.css'))
const tokens = [...appearance.matchAll(/^  --dark-[\w-]+: [^;]+;/gm),
  ...globalCSS.matchAll(/^  --font-(?:ui|mono):[^;]+;/gm)].map(match => match[0])
const licenses = []
for (const name of ['react', 'react-dom', 'scheduler', 'zustand', '@fontsource/ibm-plex-sans', '@fontsource/jetbrains-mono']) {
  licenses.push(name + '\n' + read(path.join(modules, name, 'LICENSE')))
}
fs.writeFileSync(path.join(outdir, 'LICENSES.txt'), licenses.join('\n\n').replace(/[ \t]+$/gm, '').trimEnd() + '\n')
const fonts = []
for (const family of ['ibm-plex-sans', 'jetbrains-mono']) {
  const dir = path.join(modules, '@fontsource', family)
  for (const weight of family === 'ibm-plex-sans' ? [400, 500, 600, 700] : [400, 600]) {
    const font = family + '-latin-' + weight + '-normal.woff2'
    fs.copyFileSync(path.join(dir, 'files', font), path.join(outdir, font))
    fonts.push(read(path.join(dir, 'latin-' + weight + '.css'))
      .replace(/src:.*;/, "src: url(./" + font + ") format('woff2');"))
  }
}
fs.writeFileSync(path.join(outdir, 'fonts.css'), fonts.join('\n').trimEnd() + '\n')

build({
  entryPoints: [path.join(__dirname, 'panel.jsx')],
  absWorkingDir: __dirname, nodePaths: [modules], bundle: true, minify: true,
  format: 'esm', jsx: 'automatic', target: 'es2022', outdir, legalComments: 'none',
  define: { 'process.env.NODE_ENV': '"production"' },
  plugins: [{
    name: 'site-replay',
    setup(builder) {
      // Only the panel's desktop integrations are replaced. Step navigation,
      // evidence, playback, keyboard controls and disclosures come from the app.
      builder.onResolve({ filter: /\/(graphStore|arcdApi|AgentMessageContent|useShowOnMap)$/ }, args => {
        if (args.importer === path.join(renderer, 'components/CasePanel.tsx')) {
          return { path: path.join(__dirname, 'session.jsx') }
        }
      })
      builder.onLoad({ filter: /panel\.css$/ }, args => ({
        contents: ':host {\n' + tokens.join('\n') + '\n}\n' + read(args.path),
        loader: 'css'
      }))
    }
  }]
}).catch(error => { console.error(error); process.exitCode = 1 })
