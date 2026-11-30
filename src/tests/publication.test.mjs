import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdtemp, cp, writeFile, mkdir, readFile, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { buildPublic } from '../scripts/build-public.mjs'
import { unstable_generateASSETSBinding } from 'wrangler'
import { loadFunction } from './helpers.mjs'

test('The public build contains only public assets and settings', async () => {
  const root = await mkdtemp(join(tmpdir(), 'wiki-public-'))
  try {
    for (const path of ['src', 'index.html', '404.html', 'access-blocked.html', 'access-denied.html', 'access-blocked', 'access-denied', 'login-error', 'non-identity-blocked', 'wikicambada-release.json', 'README.md', 'readmes/README.pt-BR.md']) await cp(path, join(root, path), { recursive: true })
    await mkdir(join(root, '.wikicambada/backups'), { recursive: true })
    await writeFile(join(root, '.dev.vars'), 'secret')
    await writeFile(join(root, '.wikicambada/state.json'), 'secret')
    await writeFile(join(root, '.wikicambada/backups/secret.zip'), 'secret')
    await writeFile(join(root, 'src/config/local.json'), 'secret')
    await writeFile(join(root, 'src/scripts/private.js'), 'private implementation')
    const installed = JSON.parse(await readFile(join(root, 'src/config/site.json'), 'utf8'))
    installed.site.privateToken = 'secret-token'
    Object.assign(installed.site, { name: 'Atlas & Archives', tagline: 'Independent editorial guide', homeSlug: 'atlas', editGuideSlug: 'atlas-editing' })
    installed.site.interfaceLanguage = 'en'
    installed.site.language = 'pt-BR'
    installed.features.cloudflareBadge = false
    installed.features.builtWithCloudflareBadge = true
    installed.features.search = false
    installed.access.mode = 'private'
    installed.access.superAdminEmail = 'private@example.invalid'
    Object.assign(installed.branding, { logo: '/src/media/branding/atlas.png', logoMobile: '/src/media/branding/atlas-mobile.png', favicon: '/src/media/branding/atlas-icon.png', logoDark: '/src/media/branding/atlas-dark.png' })
    installed.appearance.accentColor = '#234567'
    installed.branding.privateToken = 'secret-token'
    installed.seo = { indexing: false, disallow: ['/wiki/unlisted', '/bad\nAllow: /'], privateToken: 'secret-token' }
    installed.navigation.main = [{ label: 'Custom index', href: '/wiki/atlas-index', privateToken: 'secret-token' }, { label: 'Hidden search', href: '/search', feature: 'search' }]
    installed.navigation.community = [{ label: 'Community atlas', href: '/wiki/atlas-community' }]
    installed.navigation.external = [{ label: 'Public archive', href: 'https://archive.example.invalid/?a=1&b=2' }]
    await mkdir(join(root, 'src/media/branding'), { recursive: true })
    for (const icon of ['atlas.png', 'atlas-mobile.png', 'atlas-icon.png', 'atlas-dark.png']) await cp('src/media/images/core/cat-guard.png', join(root, 'src/media/branding', icon))
    await writeFile(join(root, 'src/config/site.json'), JSON.stringify(installed))
    await writeFile(join(root, 'src/data/wiki-icons.json'), JSON.stringify({ icons: ['/src/media/images/core/cat-guard.png'], fallback: '/src/media/images/core/cat-guard.png', privateToken: 'secret-token' }))
    const output = await buildPublic(root)
    assert.match(await readFile(join(output, '404.html'), 'utf8'), /<html lang="en" class="error-ready"[^>]*>[\s\S]*<title>Page not found/)
    assert.match(await readFile(join(output, 'access-denied/index.html'), 'utf8'), />Access denied<\/h1>/)
    for (const page of ['404.html', 'access-blocked.html', 'access-denied.html', 'access-denied/index.html', 'access-blocked/index.html', 'login-error/index.html', 'non-identity-blocked/index.html']) {
      const html = await readFile(join(output, page), 'utf8')
      const visible = html.split('<script id="wiki-static"')[0]
      assert.match(visible, /Atlas &amp; Archives/)
      assert.match(visible, /Independent editorial guide/)
      assert.match(visible, /data-random-logo src="\/src\/media\/branding\/atlas\.png"/)
      assert.match(visible, /data-random-logo-mobile src="\/src\/media\/branding\/atlas-mobile\.png"/)
      assert.match(visible, /data-random-favicon href="\/src\/media\/branding\/atlas-icon\.png"/)
      assert.match(visible, /Custom index[\s\S]*Community atlas[\s\S]*Public archive/)
      assert.match(visible, /<form hidden class="search-box".*>[\s\S]*placeholder="Search Atlas &amp; Archives"/)
      assert.match(visible, /--site-accent:#234567|%2Fedit%2Fatlas/)
      assert.doesNotMatch(visible, /Minha Wiki|WikiCambada Core|support@example\.invalid|Hidden search|cat-guard/)
      assert.doesNotMatch(html, /secret-token|private@example\.invalid/)
      const initial = JSON.parse(html.match(/id="wiki-static" type="application\/json">([^<]*)/)[1])
      assert.equal(initial.config.access.mode, 'private')
      assert.equal(initial.config.site.interfaceLanguage, 'en')
    }
    const files = await readdir(output, { recursive: true })
    assert.ok(!files.some(name => /(?:^|[\\/])readmes?(?:\.|$)/i.test(name)))
    for (const name of files) assert.ok(!/\.py$|\.zip$|\.dev.vars|state\.json|installation\.json|local\.json|setup|tests|migrations/.test(name), name)
    const config = JSON.parse(await readFile(join(output, 'src/config/site.json'), 'utf8'))
    assert.equal(config.features.cloudflareBadge, false)
    assert.equal(config.features.builtWithCloudflareBadge, true)
    assert.deepEqual(await readFile(join(output, 'src/media/images/protectedby-cloudflare.png')), await readFile('src/media/images/protectedby-cloudflare.png'))
    assert.deepEqual(await readFile(join(output, 'src/media/images/built-with-cloudflare.svg')), await readFile('src/media/images/built-with-cloudflare.svg'))
    assert.equal(config.access.superAdminEmail, undefined)
    assert.equal(config.cloudflare, undefined)
    assert.equal(config.site.privateToken, undefined)
    assert.equal(config.branding.privateToken, undefined)
    assert.deepEqual(config.seo, { indexing: false, disallow: ['/wiki/unlisted'] })
    assert.equal(config.navigation.main.at(-1).privateToken, undefined)
    assert.equal(JSON.parse(await readFile(join(output, 'src/data/wiki-icons.json'), 'utf8')).privateToken, undefined)
    await assert.rejects(buildPublic(root, join(root, 'src')), /Invalid public build destination/)
    assert.ok(!files.some(name => name.endsWith('private.js')))
    assert.ok(files.includes('src\\scripts\\theme.js') || files.includes('src/scripts/theme.js'))
    const signal = new AbortController()
    try {
      const assets = await unstable_generateASSETSBinding({ directory: output, signal: signal.signal, log: { debug() {}, info() {}, log() {}, warn() {}, error() {} } })
      const missing = await assets(new Request('https://wiki.example.com/missing-static-file'))
      assert.equal(missing.status, 404)
      assert.match(await missing.text(), /<title>Page not found — Atlas &amp; Archives<\/title>/)
      for (const path of ['/.dev.vars', '/.wikicambada/state.json', '/.wikicambada/backups/secret.zip', '/src/config/local.json', '/src/scripts/private.js', '/setup.js', '/setup.cmd', '/src/setup/server.js', '/src/setup/vendor.cjs']) assert.doesNotMatch(await (await assets(new Request('https://wiki.example.com' + path))).text(), /secret-token|private implementation|^secret$|startServer|module\.exports/)
      assert.equal((await assets(new Request('https://wiki.example.com/src/scripts/app.js'))).status, 200)
      const route = await loadFunction('functions/wiki/[[slug]].ts')
      const response = await route.onRequestGet({ request: new Request('https://wiki.example.com/wiki/alpha?revision=2'), env: { ASSETS: { fetch: assets } } })
      assert.equal(response.status, 503)
      assert.doesNotMatch(await response.text(), /src\/scripts\/app.js/)
    } finally { signal.abort() }
    installed.site.interfaceLanguage = 'pt-BR'
    installed.access.mode = 'cloudflare-access'
    installed.features.search = true
    installed.appearance.defaultTheme = 'oled'
    await writeFile(join(root, 'src/config/site.json'), JSON.stringify(installed))
    const portuguese = await readFile(join(await buildPublic(root), '404.html'), 'utf8')
    assert.match(portuguese, /<html lang="pt-BR"[^>]*data-theme="oled"/)
    assert.match(portuguese, /<title>Página não encontrada — Atlas &amp; Archives<\/title>/)
    assert.match(portuguese, /<form class="search-box"[\s\S]*placeholder="Pesquisar em Atlas &amp; Archives"/)
    assert.match(portuguese, /data-random-logo src="\/src\/media\/branding\/atlas-dark\.png"/)
  } finally { await rm(root, { recursive: true, force: true }) }
})
