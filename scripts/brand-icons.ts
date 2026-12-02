import { readFileSync, readdirSync } from 'node:fs'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import type { Plugin } from 'vite'
import { LANGUAGES } from '../src/renderer/canvas/languageDefinitions'

const moduleId = 'virtual:ambio-brand-icons'
const bucketPrefix = `${moduleId}/`
const require = createRequire(import.meta.url)

// Keep the shipped registry and language icons on the initial path. Custom
// registry entries can still name any Simple Icons slug, loaded by first letter.
export function brandIcons(registryDir: string): Plugin {
  const registryFiles = readdirSync(registryDir).filter(name => name.endsWith('.json')).map(name => join(registryDir, name))
  const catalog = require('simple-icons') as Record<string, { slug: string; title: string; path: string }>
  const icons = new Map(Object.values(catalog).map(({ slug, title, path }) => [slug, { title, path }]))
  const buckets = new Map<string, typeof icons>()
  for (const [slug, icon] of icons) {
    const initial = slug[0]
    let bucket = buckets.get(initial)
    if (!bucket) buckets.set(initial, bucket = new Map())
    bucket.set(slug, icon)
  }

  return {
    name: 'ambio-brand-icons',
    resolveId(id) {
      if (id === moduleId || id.startsWith(bucketPrefix)) return `\0${id}`
    },
    load(id) {
      if (id === `\0${moduleId}`) {
        const builtIns = new Set(LANGUAGES.map(language => language.icon))
        for (const file of registryFiles) {
          this.addWatchFile(file)
          const services = JSON.parse(readFileSync(file, 'utf8')) as Array<{ brand?: { icon?: string } }>
          for (const service of services) if (service.brand?.icon) builtIns.add(service.brand.icon)
        }
        const initial = [...builtIns].map(slug => [slug, icons.get(slug) ?? null])
        const loaders = [...buckets.keys()].map(key => `${JSON.stringify(key)}: () => import(${JSON.stringify(bucketPrefix + key)})`)
        return `export const builtInIcons = new Map(${JSON.stringify(initial)});
                const buckets = { __proto__: null, ${loaders.join(', ')} };
                export async function loadCustomIcon(slug) {
                  const bucket = await buckets[slug[0]]?.();
                  return bucket?.default[slug] ?? null;
                }`
      }
      if (id.startsWith(`\0${bucketPrefix}`)) {
        const bucket = buckets.get(id.slice(bucketPrefix.length + 1))
        if (bucket) return `export default { __proto__: null, ${[...bucket].map(([slug, icon]) => `${JSON.stringify(slug)}: ${JSON.stringify(icon)}`).join(', ')} };`
      }
    },
  }
}
