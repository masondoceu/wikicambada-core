import { copyFile, mkdir, mkdtemp, readFile, readdir, lstat, rename, rm, writeFile } from 'node:fs/promises'
import { dirname, resolve, relative, extname } from 'node:path'
import { fileURLToPath } from 'node:url'
import { configuredFeature, initialAppearance, navLinkHtml, resolveSiteConfig } from './core/config.js'
import { translate } from './core/i18n.js'
import { escapeHtml } from './core/utils.js'

function renderSystemPage(html, initial) {
  const config = resolveSiteConfig(initial.config)
  const { site, branding, appearance, navigation } = config
  const language = site.interfaceLanguage === 'en' ? 'en' : 'pt-BR'
  const t = (key, values) => translate(language, key, values)
  const enabled = key => configuredFeature(config, {}, key)
  const { theme, style } = initialAppearance(appearance)
  const asset = value => {
    if (typeof value !== 'string' || !value || /[\\\x00-\x1f]/.test(value)) return ''
    try {
      const base = 'https://wiki.invalid'
      const url = new URL(value, base)
      if (!['http:', 'https:'].includes(url.protocol) || url.username || url.password) return ''
      return url.origin === base ? url.pathname + url.search + url.hash : url.href
    } catch { return '' }
  }
  const logo = mobile => asset((['dark', 'oled'].includes(theme) && branding.logoDark) || (mobile && branding.logoMobile) || branding.logo) || '/src/media/images/core/cat-guard.png'
  const logoAttributes = { 'data-random-logo': ['src', logo(false)], 'data-random-logo-mobile': ['src', logo(true)], 'data-random-favicon': ['href', asset(branding.favicon) || logo(false)] }
  const titleKey = html.match(/data-static-title data-i18n="([^"]+)"/)?.[1]
  const origin = site.tagline ? t('static.origin', { site: site.name, tagline: site.tagline }) : site.name
  const search = t('shell.searchSite', { site: site.name })
  const navSections = ['main', 'community', 'external']
  let navIndex = 0
  const state = JSON.stringify(initial).replaceAll('<', '\\u003c')
  const email = typeof site.supportEmail === 'string' && /^[\w.!#$%&'*+/=?^`{|}~-]+@[\w.-]+\.[a-z]+$/i.test(site.supportEmail) ? site.supportEmail : ''

  return html.replace('<html lang="pt-BR" class="error-booting">', () => `<html lang="${language}" class="error-ready" data-theme="${theme}" data-theme-choice="${theme}" style="${escapeHtml(style)}">`)
    .replace("let choice = 'auto'", "let choice = document.documentElement.dataset.themeChoice || 'auto'")
    .replace(/(<([a-z][a-z0-9]*)\b[^>]*\bdata-i18n="([^"]+)"[^>]*>)[^<]*(<\/\2>)/gi, (_, open, tag, key, close) => open + escapeHtml(/\bfor="searchInput"/.test(open) ? search : t(key)) + close)
    .replace(/(<([a-z][a-z0-9]*)\b[^>]*\b(data-site-name|data-site-tagline|data-static-origin)\b[^>]*>)[^<]*(<\/\2>)/gi, (_, open, tag, key, close) => open + escapeHtml({ 'data-site-name': site.name, 'data-site-tagline': site.tagline, 'data-static-origin': origin }[key]) + close)
    .replace(/<title>[^<]*<\/title>/, () => `<title>${escapeHtml(titleKey ? `${t(titleKey)} — ${site.name}` : site.name)}</title>`)
    .replace(/<(?:img|link)\b[^>]*\b(data-random-logo-mobile|data-random-logo|data-random-favicon)(?=[\s/>])[^>]*>/g, (tag, marker) => {
      const [key, value] = logoAttributes[marker]
      return tag.replace(marker, () => `${marker} ${key}="${escapeHtml(value)}"`)
    })
    .replace(/<nav class="side-nav"[^>]*>\s*(<h2[^>]*>[^<]*<\/h2>)[\s\S]*?<\/nav>/g, (_, heading) => {
      const section = navSections[navIndex++]
      const links = (navigation[section] || []).map(item => navLinkHtml(item, enabled)).join('')
      const label = t({ main: 'shell.mainMenuLabel', community: 'shell.community', external: 'shell.tools' }[section])
      return `<nav class="side-nav" aria-label="${escapeHtml(label)}" data-static-navigation="${section}"${links ? '' : ' hidden'}>${heading}${links}</nav>`
    })
    .replace(/(aria-label=")[^"]*("\s+data-i18n-aria-label="([^"]+)")/g, (_, start, end, key) => start + escapeHtml(t(key)) + end)
    .replace('aria-label="Navegação lateral"', `aria-label="${escapeHtml(t('shell.sidebarLabel'))}"`)
    .replace('aria-label="Configurações"', `aria-label="${escapeHtml(t('shell.settings'))}"`)
    .replace('aria-label="Abas de namespace"', `aria-label="${escapeHtml(t('shell.namespaceLabel'))}"`)
    .replace('aria-label="Ações da página"', `aria-label="${escapeHtml(t('shell.pageActionsLabel'))}"`)
    .replace(/(class="theme-setting mobile-theme-setting">)\s*Tema\s*/, (_, open) => `${open}${escapeHtml(t('shell.theme'))}\n`)
    .replace(/placeholder="[^"]*"(?= data-i18n-placeholder="shell.search")/, () => `placeholder="${escapeHtml(search)}"`)
    .replace(/<form class="search-box"/, `<form${enabled('search') ? '' : ' hidden'} class="search-box"`)
    .replace(/href="\/wiki\/[^"\s]+" (data-about-link|data-edit-guide-link)/g, (_, marker) => {
      const slug = marker === 'data-about-link' ? site.aboutSlug : site.editGuideSlug
      return `href="${slug ? '/wiki/' + encodeURIComponent(slug) : '#'}" ${marker}${slug ? '' : ' hidden'}`
    })
    .replace(/href="\/api\/auth\/login\?return=[^"]*"/g, () => `href="/api/auth/login?return=${encodeURIComponent(`/edit/${site.homeSlug}`)}"`)
    .replace(/href="mailto:[^"]*"/g, () => email ? `href="mailto:${escapeHtml(email)}"` : 'hidden')
    .replace(/(data-support-email>)[^<]*/g, (_, start) => start + escapeHtml(email))
    .replace('</body>', () => `<script id="wiki-static" type="application/json">${state}</script>\n</body>`)
}

export async function buildPublic(root = resolve(dirname(fileURLToPath(import.meta.url)), '../..'), output = resolve(root, '.wikicambada/public')) {
  root = resolve(root)
  output = resolve(output)
  if (relative(root, output).replaceAll('\\', '/') !== '.wikicambada/public') throw new Error('Invalid public build destination')
  async function checkPath(path) {
    let current = root
    for (const part of relative(root, resolve(root, path)).split(/[\\/]/).filter(Boolean)) {
      current = resolve(current, part)
      try { if ((await lstat(current)).isSymbolicLink()) throw new Error(`Symbolic link in path: ${path}`) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
    }
  }
  await checkPath(relative(root, output))
  await mkdir(dirname(output), { recursive: true })
  const stage = await mkdtemp(`${output}.stage-`)
  const previous = `${stage}.previous`
  async function copy(path) {
    await checkPath(path)
    const source = resolve(root, path)
    const stat = await lstat(source)
    if (stat.isSymbolicLink()) throw new Error(`Symbolic link in asset: ${path}`)
    if (!stat.isFile()) throw new Error(`Invalid asset: ${path}`)
    const destination = resolve(stage, path)
    await mkdir(dirname(destination), { recursive: true })
    await copyFile(source, destination)
  }
  async function tree(path, extensions) {
    const stat = await lstat(resolve(root, path))
    if (stat.isSymbolicLink()) throw new Error(`Symbolic link in directory: ${path}`)
    for (const entry of await readdir(resolve(root, path), { withFileTypes: true })) {
      const child = `${path}/${entry.name}`
      if (entry.isDirectory()) await tree(child, extensions)
      else if (extensions.has(extname(entry.name).toLowerCase())) await copy(child)
    }
  }
  try {
    await checkPath('src/config/site.json')
    const config = JSON.parse(await readFile(resolve(root, 'src/config/site.json'), 'utf8'))
    await copy('index.html')
    const scripts = ['app.js', 'api.js', 'theme.js', 'media-viewer.js', 'random-icon.js', 'static-page.js']
    for (const script of scripts) await copy(`src/scripts/${script}`)
    for (const script of ['core/config.js', 'core/i18n.js', 'core/utils.js', 'renderers/wiki-markdown.js', 'renderers/wiki-renderer.js', 'routes/wiki-router.js', 'routes/wiki-special.js', 'services/wiki-api.js']) await copy(`src/scripts/${script}`)
    await copy('src/styles/wiki.css')
    for (const folder of ['images', 'fonts', 'branding']) {
      try { await tree(`src/media/${folder}`, new Set(['.png', '.jpg', '.jpeg', '.webp', '.gif', '.ico', '.svg', '.woff', '.woff2', '.ttf', '.otf'])) }
      catch (error) { if (error.code !== 'ENOENT') throw error }
    }
    const pick = (value, keys) => Object.fromEntries(keys.filter(key => value && Object.hasOwn(value, key)).map(key => [key, value[key]]))
    const publicIcons = manifest => ({ icons: Array.isArray(manifest.icons) ? manifest.icons.filter(icon => typeof icon === 'string') : [], fallback: typeof manifest.fallback === 'string' ? manifest.fallback : '' })
    await checkPath('src/data/wiki-icons.json')
    const icons = JSON.parse(await readFile(resolve(root, 'src/data/wiki-icons.json'), 'utf8'))
    await mkdir(resolve(stage, 'src/data'), { recursive: true })
    await writeFile(resolve(stage, 'src/data/wiki-icons.json'), JSON.stringify(publicIcons(icons)))
    const site = pick(config.site, ['name', 'shortName', 'tagline', 'description', 'language', 'interfaceLanguage', 'homeSlug', 'baseUrl', 'supportEmail', 'aboutSlug', 'editGuideSlug', 'defaultCategory'])
    if (Array.isArray(config.site?.randomFallbackSlugs)) site.randomFallbackSlugs = config.site.randomFallbackSlugs.filter(slug => typeof slug === 'string' && /^[a-z0-9-]+$/.test(slug)).slice(0, 100)
    const branding = pick(config.branding, ['logo', 'logoMobile', 'logoDark', 'favicon', 'coreIcon', 'coreWordmark', 'poweredByBadge', 'randomIconManifest', 'randomIcons'])
    const appearance = { ...pick(config.appearance, ['accentColor', 'defaultTheme']), fonts: pick(config.appearance?.fonts, ['interface', 'content', 'monospace']) }
    const features = { ...pick(config.features, ['search', 'talkPages', 'userPages', 'publicSuggestions', 'pageHistory', 'mediaUploads', 'templates', 'categories', 'randomPage', 'coreBadge', 'cloudflareBadge', 'builtWithCloudflareBadge', 'activityLogging']), specialPages: pick(config.features?.specialPages, ['index', 'version', 'recentPages', 'allPages', 'categories', 'randomPage']) }
    const navigation = Object.fromEntries(['main', 'community', 'external'].map(section => [section, (config.navigation?.[section] || []).map(item => pick(item, ['label', 'href', 'kind', 'feature']))]))
    const schemaVersion = config.schemaVersion
    if (branding.randomIconManifest?.startsWith('/')) {
      const path = branding.randomIconManifest.slice(1)
      if (!/^src\/(data|media)\/[a-z0-9_./-]+\.json$/i.test(path) || path.split('/').includes('..')) throw new Error('Invalid public icon manifest')
      await checkPath(path)
      const stat = await lstat(resolve(root, path))
      if (!stat.isFile() || stat.isSymbolicLink()) throw new Error('Invalid icon manifest')
      const manifest = JSON.parse(await readFile(resolve(root, path), 'utf8'))
      await mkdir(dirname(resolve(stage, path)), { recursive: true })
      await writeFile(resolve(stage, path), JSON.stringify(publicIcons(manifest)))
    }
    await mkdir(resolve(stage, 'src/config'), { recursive: true })
    const seo = { indexing: config.seo?.indexing !== false, disallow: Array.isArray(config.seo?.disallow) ? config.seo.disallow.filter(path => typeof path === 'string' && /^\/[\w./%~-]*$/.test(path) && !path.startsWith('//')).slice(0, 100) : [] }
    const publicConfig = { schemaVersion, site, branding, appearance, features, navigation, seo, access: { mode: config.access?.mode } }
    await writeFile(resolve(stage, 'src/config/site.json'), JSON.stringify(publicConfig))
    const release = JSON.parse(await readFile(resolve(root, 'wikicambada-release.json'), 'utf8'))
    await writeFile(resolve(stage, 'wikicambada-release.json'), JSON.stringify({ product: release.product, version: release.version, displayVersion: release.displayVersion, channel: release.channel, databaseSchema: release.databaseSchema }))
    const errorPages = ['404.html', 'access-blocked.html', 'access-denied.html', 'access-blocked/index.html', 'access-denied/index.html', 'login-error/index.html', 'non-identity-blocked/index.html']
    for (const path of errorPages) {
      await checkPath(path)
      const destination = resolve(stage, path)
      await mkdir(dirname(destination), { recursive: true })
      const html = await readFile(resolve(root, path), 'utf8')
      await writeFile(destination, renderSystemPage(html, { config: publicConfig, version: release.displayVersion }))
    }
    let moved = false
    try { await rename(output, previous); moved = true } catch (error) { if (error.code !== 'ENOENT') throw error }
    try { await rename(stage, output) } catch (error) { if (moved) await rename(previous, output); throw error }
    if (moved) await rm(previous, { recursive: true })
    return output
  } finally {
    await rm(stage, { recursive: true, force: true })
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) console.log(await buildPublic())
