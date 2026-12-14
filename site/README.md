# useambio.com

This is the static site for Ambio. Edit page bodies in `pages/`, shared HTML in
`layout.html`, and metadata in `build-pages.py`. The styles, script, media,
robots.txt and Cloudflare headers live directly in `public/`.

Run from `site/` with Python 3.10 or later. Commit generated HTML and the sitemap
alongside the sources. Keep plan and privacy changes together with the product
changes that require them.

```sh
python build-pages.py
npx wrangler dev --port 8821
```

From a second terminal in `site/`, run `node check.cjs` with the repo's npm
dependencies and Chrome installed. Set `BROWSER_CHANNEL` to use another installed
Playwright channel with H.264 support. The checks exercise the four service
links, error page, navigation, screenshots, player, theme and map example.

Deploy with `npx wrangler deploy` in this directory. Only `public/` is served
by the `ambio-site` Worker on useambio.com and www.useambio.com. Verify with
`node check.cjs https://useambio.com`. Accounts and relay deploy separately.

## Assets

- The demo, sheet and review images are from `../docs/media/`. The map capture
  is a frame from the demo at 17.65 seconds. The storefront example and the
  phone exchange are illustrations. Replace the exchange with a real session
  capture when the redesigned iPhone app is available.
- Brand icons come from `../resources/branding/`. Client marks match
  `../src/renderer/assets/connectors/` and its SOURCES.md.
- Newsreader and Geist are self-hosted Latin variable fonts from Fontsource.
  The font licenses ship with the files.
- The two landscapes are original generated illustrations. The social preview
  uses the light landscape, mark and homepage headline at 1200 by 630 pixels.
