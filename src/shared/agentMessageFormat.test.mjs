import assert from 'node:assert/strict'
import test from 'node:test'
import { architectureLinkTarget, fileLinkTarget, localMediaPath, localMediaUrl, messageImageSource, messageMediaSource, normalizeAgentText, safeMessageUrl, repairImagePaths, splitInlineNumberedLists, unshownImageText } from './agentMessageFormat.ts'
import { createElement } from 'react'
import { renderToStaticMarkup } from 'react-dom/server'
import Markdown from 'react-markdown'
import { codeReferenceFromText } from './codeReference.ts'

const inlineFilePath = (text, files) => codeReferenceFromText(text, files)?.relPath ?? null

test('artifact links resolve encoded identifiers without browser-specific custom scheme handling', () => {
  assert.deepEqual(architectureLinkTarget('ambio://sheet/394dba97-cb06-46b3-9e53-c4c8d231bad5'), { type: 'sheet', id: '394dba97-cb06-46b3-9e53-c4c8d231bad5' })
  assert.deepEqual(architectureLinkTarget('AMBIO://SYSTEM/arch%3Aruntime%2Fformula'), { type: 'system', id: 'arch:runtime/formula' })
  for (const href of ['https://system/example', 'ambio://file/foo', 'ambio://system/%invalid', 'ambio://sheet/', 'ambio://sheet/id?other=1']) assert.equal(architectureLinkTarget(href), null)
})

test('a numbered list written on one line is put on lines of its own', () => {
  assert.equal(
    splitInlineNumberedLists('1. Add an isMounted flag in each effect. 2. Guard `if (!isMounted) { sub?.remove(); return; }`. 3. Change it to a useRef.'),
    '1. Add an isMounted flag in each effect.\n2. Guard `if (!isMounted) { sub?.remove(); return; }`.\n3. Change it to a useRef.',
  )
  assert.equal(splitInlineNumberedLists('Lifecycle breakdown: 1. Normal startup. 2. Interrupted startup.'), 'Lifecycle breakdown:\n1. Normal startup.\n2. Interrupted startup.')
  // Already a list, a duration, or a lone number: unchanged.
  for (const text of ['1. One\n2. Two', 'It took 1.5s. Then 2. more', 'See step 2. for details']) assert.equal(splitInlineNumberedLists(text), text)
})

test('a "\\b" or "\\f" the agent meant as a letter is put back', () => {
  assert.equal(normalizeAgentText('see \u0008ackend/src and \u0008uild_query, \u000corm'), 'see backend/src and build_query, form')
})

test('a code fence written with one or two backticks becomes a real fence', () => {
  assert.equal(normalizeAgentText('Code:\n`python\nfrom a import b\n`\nAfter'), 'Code:\n```python\nfrom a import b\n```\nAfter')
  // A lone backtick with no closing line is left alone.
  assert.equal(normalizeAgentText('`python\nno close'), '`python\nno close')
  // Real fences are untouched.
  assert.equal(normalizeAgentText('```ts\nconst x = 1\n```'), '```ts\nconst x = 1\n```')
})

test('the project folder is dropped from paths in the text, but not from link targets', () => {
  const root = 'C:\\Users\\me\\shop'
  assert.equal(normalizeAgentText('Edit C:\\Users\\me\\shop\\src\\a.ts and C:/Users/me/shop/src/b.ts', root), 'Edit src\\a.ts and src/b.ts')
  const link = '[a.ts](file:///C:/Users/me/shop/src/a.ts#L5)'
  assert.equal(normalizeAgentText(link, root), link)
})

test('a file link is read as a project path with its line range', () => {
  const root = 'C:\\Users\\me\\shop'
  assert.deepEqual(fileLinkTarget('file:///C:/Users/me/shop/backend/src/skills/executor.py#L50-L67', root),
    { absolute: 'C:/Users/me/shop/backend/src/skills/executor.py', lines: '50-67', relPath: 'backend/src/skills/executor.py' })
  assert.deepEqual(fileLinkTarget('file:///C:/elsewhere/notes%20one.md', root), { absolute: 'C:/elsewhere/notes one.md' })
  assert.equal(fileLinkTarget('file:///home/me/shop/a.ts', '/home/me/shop')?.relPath, 'a.ts')
  assert.equal(fileLinkTarget('https://example.com', root), null)
})

test('an image named by a Windows path survives Markdown', () => {
  const root = 'G:\\proj'
  const shown = target => {
    let source
    const img = ({ src }) => { source = messageImageSource(src, root); return null }
    renderToStaticMarkup(createElement(Markdown, { components: { img }, urlTransform: safeMessageUrl }, normalizeAgentText(`Look: ![A front](${target})`, root)))
    return source?.path
  }
  assert.equal(shown('C:\\Users\\me\\AppData\\Local\\Temp\\shots\\front.png'), 'C:/Users/me/AppData/Local/Temp/shots/front.png')
  assert.equal(shown('C:\\Users\\me\\.claude\\_out\\a.png'), 'C:/Users/me/.claude/_out/a.png')
  assert.equal(shown('C:\\\\Users\\\\me\\\\a.png'), 'C:/Users/me/a.png')
  assert.equal(shown('<C:\\My Shots\\a b.png> "Title"'), 'C:/My Shots/a b.png')
  assert.equal(shown('G:\\proj\\Logs\\.cache\\a.png'), 'G:/proj/Logs/.cache/a.png')
  assert.equal(shown('Logs\\a.png'), 'G:/proj/Logs/a.png')
  assert.equal(shown('my\\_chart.png'), 'G:/proj/my_chart.png')
  assert.equal(shown('C:/shots/a.png'), 'C:/shots/a.png')
})

test('an image path with spaces needs no brackets', () => {
  const repaired = target => repairImagePaths(`![a](${target})`)
  assert.equal(repaired('C:\\My Shots\\a b.png'), '![a](<C:/My Shots/a b.png>)')
  assert.equal(repaired('/home/me/My Shots/a.png "The title"'), '![a](</home/me/My Shots/a.png> "The title")')
  assert.equal(repaired('C:\\Program Files (x86)\\app\\a.png'), '![a](<C:/Program Files (x86)/app/a.png>)')
  assert.equal(repaired('C:\\shots(1)\\a.png'), '![a](C:/shots(1)/a.png)')
  assert.equal(repaired('out/run 2.mp4'), '![a](<out/run 2.mp4>)')
  assert.equal(repaired('out/mock up.html'), '![a](<out/mock up.html>)')
  // Each link ends at its own parenthesis.
  assert.equal(repairImagePaths('![a](my a.png) then (see b.png) ![b](c.png) ![c](d e.png)'), '![a](<my a.png>) then (see b.png) ![b](c.png) ![c](<d e.png>)')
  for (const text of ['![a](x) and (see b.png)', '![a](not a file.) (b.png)', '![a](<out/a b.png>)', '![a](a.png "T")', '![a](https://x.test/a.png)', '`![a](a b.png)`']) assert.equal(repairImagePaths(text), text)
  let source
  const img = ({ src }) => { source = messageImageSource(src); return null }
  renderToStaticMarkup(createElement(Markdown, { components: { img }, urlTransform: safeMessageUrl }, normalizeAgentText('![a](C:\\My Shots (new)\\.x\\a b.png)')))
  assert.equal(source.path, 'C:/My Shots (new)/.x/a b.png')
})

test('only image paths outside code get their slashes changed', () => {
  const image = '![a](C:\\x\\a.png)'
  for (const text of [`Write \`${image}\` here`, `\`\`\`md\n${image}\n\`\`\``, `~~~\n${image}`, 'Run C:\\x\\a.exe', '![a](https://x.test/a\\b.png)']) assert.equal(repairImagePaths(text), text)
  assert.equal(repairImagePaths(`\`\`\`\n${image}\n\`\`\`\n\`x\` ${image}`), `\`\`\`\n${image}\n\`\`\`\n\`x\` ![a](C:/x/a.png)`)
})

test('an image that cannot be shown is named', () => {
  assert.equal(unshownImageText('The plan', 'out/plan.psd'), 'Image not shown: The plan (plan.psd)')
  assert.equal(unshownImageText('The plan', ''), 'Image not shown: The plan')
  assert.equal(unshownImageText('', undefined), 'An image could not be shown.')
})

test('an image the agent linked is found however it named the file', () => {
  const root = 'C:\\Users\\me\\shop'
  const file = path => ({ kind: 'file', path })
  // The reply has already had the project folder taken off its paths.
  assert.deepEqual(messageImageSource('docs/chart.png', root), file('C:/Users/me/shop/docs/chart.png'))
  assert.deepEqual(messageImageSource('./out/flow%20map.svg', root), file('C:/Users/me/shop/out/flow map.svg'))
  assert.deepEqual(messageImageSource('out\\chart.PNG', root), file('C:/Users/me/shop/out/chart.PNG'))
  assert.deepEqual(messageImageSource('C:\\Temp\\shot.jpg', root), file('C:/Temp/shot.jpg'))
  assert.deepEqual(messageImageSource('file:///C:/Temp/shot%201.webp', root), file('C:/Temp/shot 1.webp'))
  assert.deepEqual(messageImageSource('/tmp/plot.gif', '/home/me/shop'), file('/tmp/plot.gif'))
  assert.deepEqual(messageImageSource('https://example.com/a.png'), { kind: 'web', url: 'https://example.com/a.png' })
  // Not an image, another scheme, or a relative path with no project: not shown.
  for (const src of ['docs/notes.md', 'data:image/png;base64,AAAA', 'javascript:alert(1)', '', undefined]) assert.equal(messageImageSource(src, root), null, String(src))
  assert.equal(messageImageSource('docs/chart.png'), null)
})

test('a video the agent linked plays from disk through Ambio\'s media address', () => {
  const root = 'C:\\Users\\me\\shop'
  assert.deepEqual(messageMediaSource('out/repro.mp4', root), { kind: 'file', path: 'C:/Users/me/shop/out/repro.mp4', media: 'video' })
  assert.deepEqual(messageMediaSource('C:/Temp/run.WEBM', root), { kind: 'file', path: 'C:/Temp/run.WEBM', media: 'video' })
  assert.deepEqual(messageMediaSource('docs/chart.png', root), { kind: 'file', path: 'C:/Users/me/shop/docs/chart.png', media: 'image' })
  assert.deepEqual(messageMediaSource('out/chart.html', root), { kind: 'file', path: 'C:/Users/me/shop/out/chart.html', media: 'page' })
  assert.deepEqual(messageMediaSource('C:/Temp/mock.HTM', root), { kind: 'file', path: 'C:/Temp/mock.HTM', media: 'page' })
  assert.deepEqual(messageMediaSource('https://example.com/clip.mp4?x=1'), { kind: 'web', url: 'https://example.com/clip.mp4?x=1', media: 'video' })
  assert.deepEqual(messageMediaSource('https://img.shields.io/badge/x'), { kind: 'web', url: 'https://img.shields.io/badge/x', media: 'image' })
  assert.equal(messageMediaSource('out/notes.md', root), null)
  // The image rules the phone shares are unchanged: a video is not an image.
  assert.equal(messageImageSource('out/repro.mp4', root), null)
  const path = 'C:/Users/me/shop/out/a b#1.mp4'
  assert.equal(localMediaPath(localMediaUrl(path)), path)
  for (const url of ['ambio-media://file/', 'ambio-media://other/x.mp4', 'https://file/x.mp4', 'ambio-media://file/a/b']) assert.equal(localMediaPath(url), null, url)
})

test('a Windows path is a file, not an address with an unknown scheme', () => {
  assert.equal(safeMessageUrl('C:/Temp/shot.png'), 'C:/Temp/shot.png')
  assert.equal(safeMessageUrl('javascript:alert(1)'), '')
  assert.equal(safeMessageUrl('c:alert(1)'), '')
  assert.equal(safeMessageUrl('https://example.com/a.png'), 'https://example.com/a.png')
})

test('a link names a file by any path an agent writes, and only a file', () => {
  const root = 'C:\\Users\\me\\shop'
  assert.deepEqual(fileLinkTarget('C:/Users/me/Videos/Real%20speed.mp4', root), { absolute: 'C:/Users/me/Videos/Real speed.mp4' })
  for (const [href, relPath, lines] of [['out/clip.mp4', 'out/clip.mp4'], ['./out/a%5Cb.txt', 'out/a/b.txt'], ['/src/a.ts#L3', 'src/a.ts', '3'], ['src/a.ts:12-20', 'src/a.ts', '12-20'], ['out/a#1.mp4', 'out/a#1.mp4'], ['docs/x.md#setup', 'docs/x.md']]) {
    assert.deepEqual(fileLinkTarget(href, root), { absolute: `C:/Users/me/shop/${relPath}`, ...(lines ? { lines } : {}), relPath }, href)
  }
  assert.equal(fileLinkTarget('/home/me/Videos/a.mp4', '/home/me/shop')?.absolute, '/home/me/Videos/a.mp4')
  for (const href of ['#top', '?q=1', 'mailto:a@b.c', 'https://x.test/a.mp4', 'ambio://code/a.ts', '', undefined]) assert.equal(fileLinkTarget(href, root), null, String(href))
  assert.equal(fileLinkTarget('out/clip.mp4'), null)
})

test('a link to a path with spaces or backslashes is still a link', () => {
  assert.equal(repairImagePaths('[clip](C:\\Users\\me\\.shots\\Real speed.mp4)'), '[clip](<C:/Users/me/.shots/Real speed.mp4>)')
  assert.equal(repairImagePaths('[notes](C:/My files/plan.docx)'), '[notes](<C:/My files/plan.docx>)')
  for (const text of ['[a](b c)', '[a](https://x.test/a b.mp4)', '[a](src/a.ts "T")', '[x](y) and (z.md)']) assert.equal(repairImagePaths(text), text)
})

test('inline code naming an indexed file is recognised, in either slash style', () => {
  const files = new Set(['backend/src/database/common_queries.py'])
  assert.equal(inlineFilePath('backend\\src\\database\\common_queries.py', files), 'backend/src/database/common_queries.py')
  assert.equal(inlineFilePath('backend/src/database/common_queries.py:12', files), 'backend/src/database/common_queries.py')
  assert.equal(inlineFilePath('build_query', files), null)
})

test('a bare file name or partial path is recognised when one indexed file ends with it', () => {
  const files = new Set(['web/src/components/Chat.tsx', 'backend/src/agents/judge.py', 'backend/a/utils.py', 'backend/b/utils.py'])
  assert.equal(inlineFilePath('Chat.tsx', files), 'web/src/components/Chat.tsx')
  assert.equal(inlineFilePath('agents/judge.py:4', files), 'backend/src/agents/judge.py')
  // Two files share the name: which one is meant is unknown, so it stays code.
  assert.equal(inlineFilePath('utils.py', files), null)
  // Part of a name, a wildcard or a folder is not a file.
  assert.equal(inlineFilePath('hat.tsx', files), null)
  assert.equal(inlineFilePath('backend/src/agents/*', files), null)
  assert.equal(inlineFilePath('backend/src/agents/', files), null)
  assert.equal(inlineFilePath('orchestrator.process(...)', files), null)
})

test('file names written as plain prose become chips; code, links and unknown names do not', async () => {
  const { remarkCodeReferences } = await import('./agentMessageFormat.ts')
  const files = new Set(['backend/src/database/query_builder.py', 'backend/test_skills.py'])
  const text = (value) => ({ type: 'text', value })
  const chip = (url, label) => ({ type: 'link', url, children: [text(label)] })
  const tree = { type: 'root', children: [
    { type: 'paragraph', children: [text('See backend/src/database/query_builder.py, test_skills.py:12 and notes.py.')] },
    { type: 'paragraph', children: [{ type: 'strong', children: [text('(backend/test_skills.py)')] }] },
    { type: 'link', url: 'https://x.io', children: [text('query_builder.py')] },
    { type: 'paragraph', children: [text('https://x.io/query_builder.py')] },
    { type: 'code', value: 'query_builder.py:3' },
  ] }
  remarkCodeReferences(files)()(tree)
  assert.deepEqual(tree.children[0].children, [
    text('See '), chip('ambio://code/backend%2Fsrc%2Fdatabase%2Fquery_builder.py', 'backend/src/database/query_builder.py'), text(', '),
    chip('ambio://code/backend%2Ftest_skills.py#L12', 'test_skills.py:12'), text(' and notes.py.'),
  ])
  assert.deepEqual(tree.children[1].children[0].children, [text('('), chip('ambio://code/backend%2Ftest_skills.py', 'backend/test_skills.py'), text(')')])
  assert.deepEqual(tree.children[2].children, [text('query_builder.py')])
  assert.deepEqual(tree.children[3].children, [text('https://x.io/query_builder.py')])
  assert.deepEqual(tree.children[4], { type: 'code', value: 'query_builder.py:3' })
})

test('inline code, links and nearby line numbers from different clients all reach the same chip', async () => {
  const { remarkCodeReferences } = await import('./agentMessageFormat.ts')
  const files = new Set(['robot/heuristics.py'])
  const root = 'C:\\Users\\me\\proj'
  const text = (value) => ({ type: 'text', value })
  const paragraph = (...children) => ({ type: 'paragraph', children })
  const tree = { type: 'root', children: [
    paragraph(text('One line in evaluate_scene ('), { type: 'inlineCode', value: 'heuristics.py:114' }, text('):')),
    paragraph({ type: 'link', url: 'file:///C:/Users/me/proj/robot/heuristics.py#L50-L67', children: [text('heuristics.py')] }),
    paragraph({ type: 'link', url: 'robot/heuristics.py:9', children: [text('heuristics.py:9')] }),
    paragraph({ type: 'inlineCode', value: 'heuristics.py' }, text(' line 114 hardcodes it')),
    paragraph(text('see line 7 of '), { type: 'inlineCode', value: 'robot/heuristics.py' }),
    paragraph({ type: 'inlineCode', value: 'evaluate_scene' }),
  ] }
  remarkCodeReferences(files, root)()(tree)
  const [inline, codexLink, claudeLink, after, before, symbol] = tree.children.map(node => node.children)
  assert.deepEqual(inline[1], { type: 'link', url: 'ambio://code/robot%2Fheuristics.py#L114', children: [text('heuristics.py:114')] })
  assert.equal(codexLink[0].url, 'ambio://code/robot%2Fheuristics.py#L50-L67')
  assert.deepEqual(codexLink[0].children, [text('heuristics.py'), text(':50\u201367')])
  assert.equal(claudeLink[0].url, 'ambio://code/robot%2Fheuristics.py#L9')
  assert.deepEqual(claudeLink[0].children, [text('heuristics.py:9')])
  assert.equal(after[0].url, 'ambio://code/robot%2Fheuristics.py#L114')
  assert.deepEqual(after[0].children, [text('heuristics.py')])
  assert.equal(before[1].url, 'ambio://code/robot%2Fheuristics.py#L7')
  // A symbol name becomes a symbol link that knows which files the reply names.
  const { symbolFromAmbioHref } = await import('./symbolReference.ts')
  assert.deepEqual(symbolFromAmbioHref(symbol[0].url), { text: 'evaluate_scene', hints: { nearby: [], message: ['robot/heuristics.py'] } })
  assert.deepEqual(symbol[0].children, [text('evaluate_scene')])
})

test('a symbol learns the files named in its own paragraph first', async () => {
  const { remarkCodeReferences } = await import('./agentMessageFormat.ts')
  const { symbolFromAmbioHref } = await import('./symbolReference.ts')
  const files = new Set(['robot/heuristics.py', 'robot/server.py'])
  const paragraph = (...children) => ({ type: 'paragraph', children })
  const code = value => ({ type: 'inlineCode', value })
  const tree = { type: 'root', children: [
    paragraph(code('evaluate_scene'), { type: 'text', value: ' in ' }, code('heuristics.py:114')),
    paragraph({ type: 'text', value: 'See ' }, code('server.py'), { type: 'text', value: ' and ' }, code('Scene.update()')),
    paragraph(code('0.1'), code('speed > 0.2')),
  ] }
  remarkCodeReferences(files)()(tree)
  assert.deepEqual(symbolFromAmbioHref(tree.children[0].children[0].url).hints, { nearby: ['robot/heuristics.py'], message: ['robot/heuristics.py', 'robot/server.py'] })
  assert.deepEqual(symbolFromAmbioHref(tree.children[1].children[3].url), { text: 'Scene.update()', hints: { nearby: ['robot/server.py'], message: ['robot/heuristics.py', 'robot/server.py'] } })
  // Values and expressions stay code.
  assert.deepEqual(tree.children[2].children, [code('0.1'), code('speed > 0.2')])
})

test('architecture references read as names, open the artifact, and preserve code examples', async () => {
  const { remarkArchitectureNames } = await import('./agentMessageFormat.ts')
  const tree = { type: 'root', children: [
    { type: 'paragraph', children: [{ type: 'text', value: 'Review Skill Split (ID 394dba97-cb06-46b3-9e53-c4c8d231bad5). Formula Runtime DEPENDS_ON Dispatch.' }] },
    { type: 'paragraph', children: [{ type: 'inlineCode', value: 'system-secret-hash' }] },
    { type: 'code', value: 'system-secret-hash DEPENDS_ON Dispatch' },
    { type: 'link', url: 'https://example.com/system-secret-hash', children: [{ type: 'text', value: 'Original link' }] },
  ] }
  remarkArchitectureNames([{ id: '394dba97-cb06-46b3-9e53-c4c8d231bad5', name: 'Skill Split', type: 'sheet' }, { id: 'system-secret-hash', name: 'Formula Runtime', type: 'system' }])()(tree)
  assert.equal(tree.children[0].children[1].url, 'ambio://sheet/394dba97-cb06-46b3-9e53-c4c8d231bad5')
  assert.ok(JSON.stringify(tree.children[0]).includes('uses Dispatch'))
  assert.ok(!JSON.stringify(tree.children[0]).includes('(ID'))
  assert.equal(tree.children[1].children[0].children[0].value, 'Formula Runtime')
  assert.equal(tree.children[2].value, 'system-secret-hash DEPENDS_ON Dispatch')
  assert.equal(tree.children[3].url, 'https://example.com/system-secret-hash')
})

test('unpaired right-flanking asterisks inside bold phrases are escaped so bold stays bold', async () => {
  const { unified } = await import('unified')
  const { default: remarkParse } = await import('remark-parse')
  const parse = text => unified().use(remarkParse).parse(normalizeAgentText(text))
  const collect = node => {
    if (node.type === 'strong') return `STRONG(${(node.children ?? []).map(collect).join('')})`
    if (node.type === 'emphasis') return `EM(${(node.children ?? []).map(collect).join('')})`
    if (node.type === 'inlineCode') return `CODE(${node.value})`
    if (node.type === 'inlineMath') return `MATH(${node.value})`
    return node.value ?? (node.children ?? []).map(collect).join('')
  }

  assert.equal(collect(parse('4. **Move A* onto Burst/Jobs** reading')), 'STRONG(Move A* onto Burst/Jobs) reading')
  assert.equal(collect(parse('**Compare A* and D* search**')), 'STRONG(Compare A* and D* search)')
  assert.equal(collect(parse('**Use A*, D*, and `Neighbor*` here**')), 'STRONG(Use A*, D*, and CODE(Neighbor*) here)')
  // Intentional nested emphasis still works.
  assert.equal(collect(parse('**bold *italic* text**')), 'STRONG(bold EM(italic) text)')
  assert.equal(collect(parse('**bold *italic***')), 'STRONG(bold EM(italic))')
  // Code blocks and unclosed bold spans are untouched.
  assert.equal(normalizeAgentText('```\n**Move A* onto Burst/Jobs**\n```'), '```\n**Move A* onto Burst/Jobs**\n```')
  assert.equal(normalizeAgentText('**Move A* unclosed'), '**Move A* unclosed')
})

test('space-containing markdown files in subfolders or prose resolve to chips', async () => {
  const { remarkCodeReferences } = await import('./agentMessageFormat.ts')
  const files = new Set(['Docs/Project Radial Manifesto.md', 'ToDo.md'])
  const text = (value) => ({ type: 'text', value })
  const chip = (url, label) => ({ type: 'link', url, children: [text(label)] })
  const tree = { type: 'root', children: [
    { type: 'paragraph', children: [
      text('I got this from ('), { type: 'inlineCode', value: 'Project Radial Manifesto.md' }, text('), and '), { type: 'inlineCode', value: 'ToDo.md' }, text('.'),
    ] },
    { type: 'paragraph', children: [text('See Project Radial Manifesto.md:12 for details.')] },
  ] }
  remarkCodeReferences(files)()(tree)
  assert.deepEqual(tree.children[0].children, [
    text('I got this from ('),
    chip('ambio://code/Docs%2FProject%20Radial%20Manifesto.md', 'Project Radial Manifesto.md'),
    text('), and '),
    chip('ambio://code/ToDo.md', 'ToDo.md'),
    text('.'),
  ])
  assert.deepEqual(tree.children[1].children, [
    text('See '),
    chip('ambio://code/Docs%2FProject%20Radial%20Manifesto.md#L12', 'Project Radial Manifesto.md:12'),
    text(' for details.'),
  ])
})

test('trailing plural s on inline code and symbol chips folds into the pill', async () => {
  const { remarkCodeReferences, remarkPluralInlineCode } = await import('./agentMessageFormat.ts')
  const { symbolFromAmbioHref } = await import('./symbolReference.ts')
  const files = new Set(['Assets/ChunkData.cs'])
  const text = (value) => ({ type: 'text', value })
  const code = (value) => ({ type: 'inlineCode', value })
  const tree = { type: 'root', children: [
    { type: 'paragraph', children: [text('into '), code('NativeArray'), text('s in '), code('ChunkData.cs')] },
    { type: 'paragraph', children: [{ type: 'strong', children: [text('No '), code('GameObject'), text('s:')] }] },
    { type: 'paragraph', children: [code('WorkGiver'), text('s and '), code('List<int>'), text('s and '), code('ChunkManager'), text("'s")] },
  ] }
  remarkCodeReferences(files)()(tree)
  remarkPluralInlineCode()()(tree)
  const nativeArray = tree.children[0].children[1]
  assert.equal(symbolFromAmbioHref(nativeArray.url)?.text, 'NativeArray')
  assert.deepEqual(nativeArray.children, [text('NativeArrays')])
  assert.deepEqual(tree.children[0].children[2], text(' in '))
  const gameObject = tree.children[1].children[0].children[1]
  assert.equal(symbolFromAmbioHref(gameObject.url)?.text, 'GameObject')
  assert.deepEqual(gameObject.children, [text('GameObjects')])
  assert.deepEqual(tree.children[1].children[0].children[2], text(':'))
  const symbolLink = tree.children[2].children[0]
  assert.equal(symbolFromAmbioHref(symbolLink.url)?.text, 'WorkGiver')
  assert.deepEqual(symbolLink.children, [text('WorkGivers')])
  assert.deepEqual(tree.children[2].children[2], code('List<int>'))
  assert.deepEqual(tree.children[2].children[3], text('s and '))
  assert.equal(symbolFromAmbioHref(tree.children[2].children[4].url)?.text, 'ChunkManager')
  assert.deepEqual(tree.children[2].children[5], text("'s"))

  // Plain inlineCode (e.g. before files load or in thinking) folds directly into inlineCode.
  const plainTree = { type: 'root', children: [
    { type: 'paragraph', children: [text('into '), code('NativeArray'), text('s and '), code('GameObject'), text('s:')] },
  ] }
  remarkCodeReferences(new Set())()(plainTree)
  remarkPluralInlineCode()()(plainTree)
  assert.deepEqual(plainTree.children[0].children, [text('into '), code('NativeArrays'), text(' and '), code('GameObjects'), text(':')])
})
