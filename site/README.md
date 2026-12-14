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
links, error page, navigation, screenshots, player, theme, map example and
supported client strip.

Deploy with `npx wrangler deploy` in this directory. Only `public/` is served
by the `ambio-site` Worker on useambio.com and www.useambio.com. Verify with
`node check.cjs https://useambio.com`. Accounts and relay deploy separately.

## Assets

- The demo, sheet and review images are from `../docs/media/`. The map capture
  is a frame from the demo at 17.65 seconds. The storefront example and the
  phone exchange are illustrations. Replace the exchange with a real session
  capture when the redesigned iPhone app is available.
- Icons come from `../resources/branding/` and wordmarks from
  `../src/renderer/assets/branding/`. Geist is a self-hosted Latin variable
  font from Fontsource. The license ships with it.
- `model.svg` is the inline drawing of the storefront project. The phone
  illustration reuses its symbols. The live map and agent plan switch the
  highlighted connection and caption together.
- The build copies the desktop product marks and notices from
  `src/renderer/assets/connectors/`. Keep the product list in `build-pages.py`
  aligned with `src/renderer/components/connectorMarks.ts`. Combine routes
  for different surfaces of the same product into a single entry.
- The 1200 by 630 social preview uses the same model, wordmark and headline.
