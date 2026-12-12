/** Ambio's look for the service's own pages: the mark, the palette and the card layout. */

export const MARK = `<svg class="mark" viewBox="0 0 128 128" aria-hidden="true"><rect width="128" height="128" rx="28" fill="#244b45"/><path fill="#f5f3ed" d="M17 108 48 31Q52 20 62 20V40L49 74Q56 68 64 68Q72 68 79 74L66 40V20Q76 20 80 31L111 108H89L85 96Q80 83 64 83Q48 83 43 96L39 108Z"/></svg>`

export const PAGE_STYLE = `
  :root {
    color-scheme: light dark;
    --bg: #f1f4f2; --card: #ffffff; --ink: #192723; --muted: #50635c; --faint: #64746d; --line: #dce4df;
    --accent: #196457; --accent-ink: #ffffff; --accent-soft: #e1efe9; --danger: #824139; --danger-soft: #f4e4df; --field: #f7f9f8;
  }
  @media (prefers-color-scheme: dark) {
    :root {
      --bg: #131817; --card: #1b2320; --ink: #ecf2ee; --muted: #a4b4ad; --faint: #8b9c93; --line: #35453d;
      --accent: #8dd5c2; --accent-ink: #12241e; --accent-soft: #273e36; --danger: #e39a8f; --danger-soft: #3a2421; --field: #222c28;
    }
  }
  * { box-sizing: border-box; }
  html, body { height: 100%; }
  body {
    margin: 0; display: flex; flex-direction: column; align-items: center; justify-content: center; padding: 32px 16px;
    background: var(--bg); color: var(--ink);
    font: 15px/1.5 -apple-system, BlinkMacSystemFont, "Segoe UI Variable Text", "Segoe UI", system-ui, sans-serif;
    -webkit-font-smoothing: antialiased;
  }
  .brand { display: flex; align-items: center; gap: 10px; margin: 0 0 20px; font-weight: 650; font-size: 17px; letter-spacing: -0.01em; }
  .mark { width: 32px; height: 32px; display: block; }
  main {
    width: min(400px, 100%); background: var(--card); border: 1px solid var(--line); border-radius: 18px; padding: 32px;
    box-shadow: 0 1px 2px rgb(0 0 0 / 0.04), 0 12px 32px rgb(0 0 0 / 0.06);
  }
  h1 { font-size: 22px; line-height: 1.25; letter-spacing: -0.015em; margin: 0 0 8px; font-weight: 650; }
  p { margin: 0 0 20px; color: var(--muted); }
  .small { font-size: 13px; color: var(--faint); }
  footer { margin-top: 20px; font-size: 12.5px; color: var(--faint); text-align: center; max-width: 400px; }
  footer a { color: inherit; }
  [hidden] { display: none !important; }
`
