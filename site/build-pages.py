"""Build the static pages and sitemap. Only public/ ships to Cloudflare."""
from html import escape
from pathlib import Path
import re

root = Path(__file__).resolve().parent
public = root / 'public'
origin = 'https://useambio.com'
descriptions = {
    'index': 'Draw a plan, send it to a coding agent, and check what it built on a live map of your code. Free and open source for Mac, Windows and Linux.',
    'privacy': 'What stays on your computer, what Ambio’s relay can see, and how to manage or delete your account data.',
    'support': 'Get help with Ambio, pair your iPhone, manage Ambio Pro, or report a bug.',
    'terms': 'Terms for Ambio accounts, the hosted relay and Ambio Pro subscriptions through Apple and Paddle.',
    'refunds': 'How to request a refund for Ambio Pro through Paddle or Apple.',
    '404': 'Find your way back to Ambio or contact support.',
}
shell = (root / 'layout.html').read_text(encoding='utf-8')
urls = []


def document(body):
    links = []

    def heading(match):
        title = match[1]
        slug = re.sub('[^a-z0-9]+', '-', title.lower()).strip('-')
        links.append(f'<a href="#{slug}">{title}</a>')
        return f'<h2 id="{slug}">{title}</h2>'

    body = re.sub('<h2>(.*?)</h2>', heading, body)
    nav = '<nav class="contents" aria-label="On this page">' + '\n'.join(links) + '</nav>' if links else ''
    return f'<div class="doc wrap"><article>{body}</article>{nav}</div>'


for source in sorted((root / 'pages').glob('*.html')):
    name = source.stem
    home = name == 'index'
    url = origin + '/' + ('' if home else name)
    body = source.read_text(encoding='utf-8').strip()
    if home:
        title = 'Ambio | Draw what your agent should build'
        model = (root / 'model.svg').read_text(encoding='utf-8')
        body = body.replace('<!-- model -->', model.rstrip())
    else:
        title = re.search('<h1>(.*?)</h1>', body)[1] + ' | Ambio'
        body = document(body)
    if name == '404':
        meta = '<meta name="robots" content="noindex">'
    else:
        urls.append(url)
        meta = f'<link rel="canonical" href="{url}">\n<meta property="og:url" content="{url}">'
    html = shell.format(title=escape(title), description=escape(descriptions[name]), meta=meta,
                        page='home' if home else 'document', body=body)
    (public / source.name).write_text(html, encoding='utf-8', newline='\n')

sitemap = ['<?xml version="1.0" encoding="UTF-8"?>',
           '<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">']
sitemap.extend(f'  <url><loc>{url}</loc></url>' for url in urls)
(public / 'sitemap.xml').write_text('\n'.join([*sitemap, '</urlset>', '']), encoding='utf-8', newline='\n')
