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
links, error page, navigation, demo, walkthrough chapters and playback, theme,
map, supported client strip and the desktop investigation replay.

Deploy with `npx wrangler deploy` in this directory. Only `public/` is served
by the `ambio-site` Worker on useambio.com and www.useambio.com. Verify with
`node check.cjs https://useambio.com`. Accounts and relay deploy separately.

## Assets

- The full demo comes from `../docs/media/ambio-demo.mp4`. The silent walkthrough
  uses seconds 17 to 47 of that film. It shows the desktop app on Ambio’s own
  repository with a staged agent run. To extract it from the site directory:

  ```sh
  ffmpeg -ss 17 -t 30 -i public/media/ambio-demo.mp4 -vf "crop=1536:864:192:178,scale=1280:720:flags=bicubic" -an -c:v libx264 -crf 25 -preset slow -pix_fmt yuv420p -force_key_frames "0,7,14,19,24" -movflags +faststart public/media/rules-engine.mp4
  ffmpeg -i public/media/rules-engine.mp4 -vf "fps=1,scale=256:144,tile=6x5" -frames:v 1 -quality 74 public/media/timeline.webp
  ```

  `rules-engine.webp` uses the opening frame. `chapters.webp` stacks five
  240 by 162 detail crops from the recording. Keep the chapter links in
  `pages/index.html` aligned with the cuts and the preview sheet.
- Agent Remote uses a single envelope travelling along the path between
  the devices. With reduced motion it stays at the midpoint.
- Icons come from `../resources/branding/` and wordmarks from
  `../src/renderer/assets/branding/`. Geist is a self-hosted Latin variable
  font from Fontsource. The license ships with it.
- `model.svg` has four live systems inside the Index Daemon and a wireframe
  Rules Engine beside the Local API. The phone reuses the map’s materials.
  Keep the building IDs and `data-system` values aligned with `data-contents`
  and `data-caption` in `pages/index.html`. File examples come from the Go
  packages in `archd-go/internal/`. The two proposed filenames come from
  the sheet in the film.
- The build copies the desktop product marks and notices from
  `src/renderer/assets/connectors/`. Keep the product list in `build-pages.py`
  aligned with `src/renderer/components/connectorMarks.ts`. Combine routes
  for different surfaces of the same product into a single entry.
- The 1200 by 630 social preview uses the same model, wordmark and headline.

## Desktop investigation replay

After changing the panel, its styles or the example, run `node replay/build.cjs`
from `site/` with the root npm dependencies installed. Commit the generated
`public/replay/` files. The build imports the desktop `CasePanel`, disclosures,
case reducer and styles. The small browser store plays one case. A source
link opens the sample file at the selected step. There is no workspace access.

`replay/runs.json` contains the two reports from archd's `RunExperiment`
and `analyzeRun`, limited to panel fields. The case narrative and timing in
`session.jsx` are written for the walkthrough. To reproduce the reports, use
the two versions of `search.py` in `panel.jsx`, watch `visible_files` and run
`python test_search.py` with the following test. Keep machine-specific paths
out of the public fixture, including those in tracebacks.

```python
from search import visible_files

files = ["app.py", "design.md", "search.py"]
assert visible_files(files, ".py") == ["app.py", "search.py"]
assert visible_files(files, "") == ["app.py", "design.md", "search.py"], "Clearing the filter should restore all three files"
print("OK: all three files restored")
```
