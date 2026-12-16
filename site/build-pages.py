"""Writes the legal and support pages around their text in pages/, with the site's header and footer. Run from site/: python build-pages.py"""
import pathlib
here = pathlib.Path(__file__).parent
shell = """<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>{title} | Ambio</title>
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="stylesheet" href="/style.css">
</head>
<body>
<div class="wrap">
  <header class="top">
    <a class="brand" href="/"><img src="/favicon.svg" alt=""><span>Ambio</span></a>
    <nav aria-label="Site">
      <a href="/#phone">iPhone</a>
      <a href="/#pricing">Pricing</a>
      <a href="https://github.com/maxwmeadow/Ambio">GitHub</a>
    </nav>
  </header>
  <main class="doc">
{body}
  </main>
  <footer class="bottom">
    <span>Ambio</span>
    <nav aria-label="Legal and help">
      <a href="/support">Support</a>
      <a href="/privacy">Privacy</a>
      <a href="/terms">Terms</a>
      <a href="/refunds">Refunds</a>
    </nav>
  </footer>
</div>
</body>
</html>
"""
for source in sorted((here / 'pages').glob('*.html')):
    text = source.read_text(encoding='utf-8')
    title = text.split('<h1>', 1)[1].split('</h1>', 1)[0]
    (here / 'public' / source.name).write_text(shell.format(title=title, body=text.rstrip()), encoding='utf-8', newline='\n')
    print('wrote', source.name)
