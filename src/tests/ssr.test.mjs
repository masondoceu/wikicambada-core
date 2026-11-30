import test from 'node:test'
import assert from 'node:assert/strict'
import { SITE_CONFIG, APP_VERSION, featureEnabled } from '../scripts/core/config.js'
import { interfaceLanguage, interfaceLocale } from '../scripts/core/i18n.js'
import { pageUrl } from '../scripts/core/utils.js'
import { articleHtml, createWikiRenderer } from '../scripts/renderers/wiki-renderer.js'
import { createMarkdownRenderer } from '../scripts/renderers/wiki-markdown.js'
import { createWikiRouter } from '../scripts/routes/wiki-router.js'
import { clearPublicCache } from '../scripts/services/wiki-api.js'
import { database, loadFunction } from './helpers.mjs'

test('SSR and CSR produce the same editorial HTML for the same configuration', () => {
  const previous = globalThis.window
  const href = 'https://example.test/wiki/exemplo'
  const runtime = { config: SITE_CONFIG, href, origin: new URL(href).origin, version: APP_VERSION, pageUrl,
    featureEnabled, language: interfaceLanguage, locale: interfaceLocale }
  const page = {
    slug: 'exemplo', title: 'Exemplo', updatedAt: '2025-04-10T12:00:00Z', categories: ['Guias'],
    content: '__TOC__\n\n## Seção\n\n[[Outro#seção|mais]][^fonte]\n\n{{cartao}}\n\n:::quote\nUma citação\n:::\n\n| A | B |\n| --- | --- |\n| 1 | 2 |\n\n```html\n<figure>\n```\n\n[^fonte]: **Uma fonte**'
  }
  const context = { templates: [{ slug: 'cartao', title: 'Cartão', renderMarkdown: '**Predefinição**' }] }
  try {
    globalThis.window = { location: { href } }
    const clientHtml = articleHtml(page, context)
    assert.match(clientHtml, /<strong>Predefinição<\/strong>/)
    assert.match(clientHtml, /href="\/wiki\/outro#se%C3%A7%C3%A3o"/)
    assert.match(clientHtml, /&lt;figure&gt;/)
    assert.match(clientHtml, /href="#wiki:references">Referências<\/a>/)
    assert.match(clientHtml, /id="wiki:ref-1"><p><strong>Uma fonte/)
    assert.equal(createWikiRenderer(runtime).articleHtml(page, context), clientHtml)
  } finally { globalThis.window = previous }
})

test('Existing sitemap partitions stay valid when their URLs are excluded from indexing', async () => {
  const DB = await database()
  try {
    DB.sqlite.exec(`
      WITH RECURSIVE fixture(n) AS (VALUES(1) UNION ALL SELECT n+1 FROM fixture WHERE n < 1001)
      INSERT INTO pages (id, slug, title, current_revision_id, created_at, updated_at)
      SELECT 'p' || n, 'excluded-' || n, 'Example ' || n, 'r' || n, '2025-01-01', '2025-01-01' FROM fixture;
      INSERT INTO revisions (id, page_id, revision_number, author_email, content_markdown, created_at)
      SELECT current_revision_id, id, 1, 'fixture@example.test', 'Editorial content', '2025-01-01' FROM pages;
    `)
    const { onRequestGet } = await loadFunction('functions/sitemap.xml.ts')
    const env = { DB, ASSETS: { fetch: () => Response.json({ seo: { disallow: ['/wiki/excluded-'] } }) } }
    const read = suffix => onRequestGet({ request: new Request('https://wiki.example.test/sitemap.xml' + suffix), env })
    assert.match(await (await read('')).text(), /sitemap\.xml\?page=2/)
    const filtered = await read('?page=2')
    assert.equal(filtered.status, 200)
    assert.doesNotMatch(await filtered.text(), /<url>/)
    assert.equal((await read('?page=3')).status, 404)
  } finally { DB.sqlite.close() }
})

test('The sitemap omits stored slugs shadowed by generated routes', async () => {
  const DB = await database()
  try {
    for (const slug of ['main-page', 'valid', 'version', 'todas-as-paginas', 'categoria/example']) {
      DB.sqlite.prepare("INSERT INTO pages (id, slug, title, created_at, updated_at) VALUES (?, ?, ?, '2025-01-01', '2025-01-01')").run(slug, slug, slug)
      DB.sqlite.prepare("INSERT INTO revisions (id, page_id, revision_number, author_email, content_markdown, created_at) VALUES (?, ?, 1, 'editor@example.test', 'Article', '2025-01-01')").run('rev-' + slug, slug)
      DB.sqlite.prepare('UPDATE pages SET current_revision_id = ? WHERE id = ?').run('rev-' + slug, slug)
    }
    const { onRequestGet } = await loadFunction('functions/sitemap.xml.ts')
    const env = { DB, ASSETS: { fetch: () => Response.json({ site: { homeSlug: 'main-page' } }) } }
    const request = new Request('https://wiki.example.test/sitemap.xml')
    const response = await onRequestGet({ request, env })
    assert.equal(response.status, 200)
    assert.deepEqual([...((await response.text()).matchAll(/<loc>([^<]+)<\/loc>/g))].map(match => match[1]), ['https://wiki.example.test/', 'https://wiki.example.test/wiki/valid'])
  } finally { DB.sqlite.close() }
})

const markdown = () => createMarkdownRenderer({
  href: 'https://wiki.example.test/wiki/article', origin: 'https://wiki.example.test',
  config: { site: { homeSlug: 'main-page' } }, pageUrl, featureEnabled, language: () => 'en'
})

test('Bibliographic references follow first use and have a distinct backlink for every occurrence', () => {
  const renderer = markdown()
  const source = '[^a]: **First definition**\n\nA[^b][^a], B[^b].\n\n[^b]: [Source](https://example.test/source)\n    and `code`\n\n    Another paragraph.\n[^a]: Duplicate\n[^unused]: Unused'
  const html = renderer.markdownToHtml(source)
  assert.match(html, /wiki:ref-1">\[1\]<\/a><\/sup><sup[^>]+><a href="#wiki:ref-2">\[2\]/)
  assert.match(html, /id="wiki:ref-1">[\s\S]*href="https:\/\/example\.test\/source">Source<\/a> and <code>code<\/code><\/p><p>Another paragraph\./)
  assert.match(html, /href="#wiki:cite-1-1"[\s\S]*href="#wiki:cite-1-2"/)
  assert.match(html, /id="wiki:ref-2"><p><strong>First definition<\/strong>/)
  assert.doesNotMatch(html, /\[\^|Duplicate|Unused/)
  const ids = [...html.matchAll(/ id="([^"]+)"/g)].map(match => match[1])
  assert.equal(new Set(ids).size, ids.length)
  for (const [, target] of html.matchAll(/href="#([^"]+)"/g)) assert.ok(ids.includes(target), target)
  assert.equal(renderer.markdownToHtml(source), html)
})

test('Reference placement honors a manual heading, editorial language and literal Markdown', () => {
  const renderer = markdown()
  const html = renderer.markdownToHtml('Text[^a]\n\n## Fontes\n\n__REFERENCES__\n\nEnd\n\n[^a]: Source', { contentLanguage: 'en' })
  assert.match(html, /id="fontes"[\s\S]*<ol class="wiki-references">[\s\S]*<\/ol><p>End/)
  assert.doesNotMatch(html, />References<\/h2>/)
  assert.match(renderer.markdownToHtml('Text[^a]\n[^a]: Source', { contentLanguage: 'pt-BR' }), />Referências<\/h2>/)
  const literal = renderer.markdownToHtml('Manual [1] [3] [6]. Missing [^a]. `[^a]`.\n\n```\n[^a]: example\n```\n\n~~~\n[^a]: another example\n~~~\n\n[^broken id]: Text\n\n__REFERENCES__')
  assert.match(literal, /Manual \[1\] \[3\] \[6\]\. Missing \[\^a\]\. <code>\[\^a\]<\/code>/)
  assert.match(literal, /<pre><code>\[\^a\]: example<\/code><\/pre><pre><code>\[\^a\]: another example/)
  assert.match(literal, /\[\^broken id\]: Text/)
  assert.doesNotMatch(literal, /wiki-references|__REFERENCES__/)
  const unsafe = renderer.markdownToHtml('Notes[^a]\n[^a]: <strong>literal</strong> [Unsafe](javascript:void)')
  assert.match(unsafe, /&lt;strong&gt;literal&lt;\/strong&gt; <a href="#">Unsafe/)
  assert.doesNotMatch(renderer.markdownToHtml('Missing [^a]'), /wiki-reference/)
})

test('Expanded templates share article numbering without overwriting definitions from other scopes', () => {
  const templates = [{ slug: 'quote-card', renderMarkdown: 'Template[^ref] and article[^shared].\n\n[^ref]: **{{{text}}}**' }]
  const source = 'Article[^ref].\n\n{{quote-card|text=One}}\n\n{{quote-card|text=Two}}\n\n{{quote-card|text=One}}\n\n[^ref]: Original\n[^shared]: Shared'
  const html = markdown().markdownToHtml(source, { templates })
  assert.deepEqual([...html.matchAll(/wiki-citation[^>]*><a href="#wiki:ref-(\d+)"/g)].map(match => match[1]), ['1', '2', '3', '4', '3', '2', '3'])
  assert.match(html, /wiki:ref-2"><p><strong>One<\/strong>/)
  assert.match(html, /wiki:ref-4"><p><strong>Two<\/strong>/)
})

test('Large articles render every citation and backlinks even when many calls share a long source', () => {
  const count = 750
  const articles = Array.from({ length: count }, (_, index) => `Paragraph ${index}.[^shared][^source-${index}]\n\n`)
  const sources = Array.from({ length: count }, (_, index) => `[^source-${index}]: Source ${index}.\n`)
  const html = markdown().markdownToHtml(articles.join('') + sources.join('') + `[^shared]: ${'Long source. '.repeat(2000)}`)
  assert.equal([...html.matchAll(/class="wiki-citation"/g)].length, 2 * count)
  assert.equal([...html.matchAll(/<li id="wiki:ref-/g)].length, count + 1)
  assert.equal([...html.matchAll(/href="#wiki:cite-/g)].length, 2 * count)
  assert.match(html, /id="wiki:ref-751"><p>Source 749\./)
})

test('Markdown follows native same-origin file links and keeps wiki links in the SPA', () => {
  const renderer = markdown()
  assert.equal(renderer.inlineMarkdown('[File](/api/files/example/content)'), '<a href="/api/files/example/content">File</a>')
  assert.match(renderer.inlineMarkdown('[Article](/wiki/article)'), /data-link="page" data-slug="article"/)
})

test('Background blocks accept a gradient value and reject additional CSS declarations', () => {
  const renderer = markdown()
  const body = gradient => `:::background\ngradient: ${gradient}\n\nSample\n:::`
  const valid = 'linear-gradient(180deg, rgba(255,255,255,.85), #fff)'
  assert.match(renderer.markdownToHtml(body(valid)), /style="--wiki-box-bg: linear-gradient/)
  assert.doesNotMatch(renderer.markdownToHtml(body(valid + '; color: red')), /style=/)
})

test('Multiline templates render within the shared transclusion budget', () => {
  const renderer = markdown()
  const options = { templates: [{ slug: 'sample', renderMarkdown: 'Hello {{{who}}}.' }] }
  assert.match(renderer.markdownToHtml('{{Sample\n|who=reader\n}}\n\nNext paragraph.', options), /Hello reader\.[\s\S]*Next paragraph/)
  const large = { templates: [{ slug: 'sample', renderMarkdown: '{{{who}}}'.repeat(1050) }] }
  assert.match(renderer.markdownToHtml(`{{Sample|who=${'a'.repeat(1000)}}}`, large), /transclusion limit reached/)
})

test('The SPA keeps the initial article and commits only the latest concurrent navigation', async () => {
  const before = { document: globalThis.document, window: globalThis.window, history: globalThis.history, fetch: globalThis.fetch }
  const requests = []
  const renders = []
  const scrolls = []
  const deferred = Promise.withResolvers()
  const progress = { classList: { add() {}, remove() {} }, style: { setProperty() {} } }
  const app = {
    querySelectorAll: () => [],
    setAttribute() {},
    set innerHTML(value) { renders.push(value) }
  }
  const listeners = []
  try {
    globalThis.document = {
      addEventListener: () => {},
      querySelector: selector => selector === '[data-route-progress]' ? progress : null,
      querySelectorAll: () => [],
      getElementById: id => ({ scrollIntoView() { scrolls.push(id) } })
    }
    globalThis.window = {
      location: new URL('https://example.test/wiki/exemplo#secao'), scrollY: 420,
      addEventListener: name => listeners.push(name), setInterval: () => {},
      scrollTo: options => scrolls.push(options.top)
    }
    globalThis.history = {
      state: null,
      replaceState(state) { this.state = state }
    }
    globalThis.fetch = async path => {
      const route = new URL(path, 'https://example.test').pathname
      requests.push(route)
      if (route === '/api/auth/me') return Response.json({ authenticated: false })
      if (route === '/api/system/status') return Response.json({ ok: true, status: {} })
      if (route === '/api/pages/obsolete') return deferred.promise
      if (route === '/api/pages/latest') return Response.json({ slug: 'latest', title: 'Latest', content: '## Destination' })
      if (route === '/api/pages') return Response.json({ pages: [], total: 2, revisions: 2, nextOffset: null })
      if (route === '/api/categories' || route === '/api/templates') return Response.json([])
      assert.fail('Unexpected request: ' + route)
    }
    const router = createWikiRouter({ app, searchForm: { addEventListener() {} } })
    await router.boot({ slug: 'exemplo' })
    assert.deepEqual(requests, ['/api/auth/me', '/api/system/status'])
    assert.deepEqual(listeners.sort(), ['popstate', 'scroll'])
    assert.ok(history.state.wikiEntry)
    assert.deepEqual(renders, [])
    assert.deepEqual(scrolls, [])

    window.location = new URL('/wiki/obsolete', window.location)
    history.state = { wikiEntry: 'obsolete' }
    const old = router.route({ scrollToTop: true })
    window.location = new URL('/wiki/latest#destination', window.location)
    history.state = { wikiEntry: 'latest' }
    await router.route({ scrollToTop: true })
    deferred.resolve(Response.json({ slug: 'obsolete', title: 'Obsolete', content: 'Old article' }))
    await old
    assert.equal(renders.length, 1)
    assert.match(renders[0], /<h1>Latest<\/h1>/)
    assert.deepEqual(scrolls, ['destination'])
  } finally {
    clearPublicCache()
    Object.assign(globalThis, before)
  }
})
