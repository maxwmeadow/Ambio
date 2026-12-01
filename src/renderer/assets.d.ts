declare module '*.svg' {
  const assetUrl: string
  export default assetUrl
}

declare module '*.png' {
  const assetUrl: string
  export default assetUrl
}

declare module '*?worker&url' {
  const assetUrl: string
  export default assetUrl
}
declare module 'virtual:ambio-brand-icons' {
  type BrandIcon = { title: string; path: string }
  export const builtInIcons: ReadonlyMap<string, BrandIcon | null>
  export function loadCustomIcon(slug: string): Promise<BrandIcon | null>
}
