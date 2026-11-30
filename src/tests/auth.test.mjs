import test from 'node:test'
import assert from 'node:assert/strict'
import { database, loadFunction } from './helpers.mjs'

const auth = await loadFunction('functions/api/_lib/access.ts')
const keys = await crypto.subtle.generateKey({ name: 'RSASSA-PKCS1-v1_5', modulusLength: 2048, publicExponent: new Uint8Array([1, 0, 1]), hash: 'SHA-256' }, true, ['sign', 'verify'])
const jwk = { ...await crypto.subtle.exportKey('jwk', keys.publicKey), kid: 'test' }
const originalFetch = globalThis.fetch
let jwksRequests = 0
globalThis.fetch = async () => {
  jwksRequests++
  return Response.json({ keys: [jwk] })
}
const env = { ACCESS_TEAM_DOMAIN: 'https://team.cloudflareaccess.com', ACCESS_AUD: 'wiki', ACCESS_STRICT: 'true' }
async function request(payload = {}, header = {}) {
  const now = Math.floor(Date.now() / 1000)
  const encode = value => Buffer.from(JSON.stringify(value)).toString('base64url')
  const data = `${encode({ alg: 'RS256', kid: 'test', ...header })}.${encode({ email: 'editor@example.com', iss: env.ACCESS_TEAM_DOMAIN, aud: ['wiki'], exp: now + 600, iat: now, ...payload })}`
  const signature = Buffer.from(await crypto.subtle.sign('RSASSA-PKCS1-v1_5', keys.privateKey, new TextEncoder().encode(data))).toString('base64url')
  return new Request('https://wiki.example.com/api/secure/pages', { headers: { 'cf-access-jwt-assertion': `${data}.${signature}` } })
}

test('Expired or inapplicable Access tokens are rejected before loading signing keys', async () => {
  const before = jwksRequests
  for (const claims of [{ exp: 1 }, { iss: 'https://other.example.com' }, { aud: 'other-audience' }]) {
    assert.equal((await auth.readAccessIdentity(await request(claims), env)).authenticated, false)
  }
  assert.equal(jwksRequests, before)
})

test('Access validates the signature, issuer, audience, exp, nbf, iat and algorithm', async () => {
  const DB = await database()
  assert.equal((await auth.readAccessUser(await request(), { ...env, DB })).canEdit, true)
  for (const payload of [{ iss: 'https://other.example.com' }, { aud: ['other'] }, { exp: undefined }, { exp: 1 }, { nbf: 9999999999 }, { iat: 9999999999 }, { email: undefined }]) assert.equal((await auth.readAccessUser(await request(payload), { ...env, DB })).authenticated, false)
  assert.equal((await auth.readAccessUser(await request({}, { alg: 'HS256' }), { ...env, DB })).authenticated, false)
  const signed = await request()
  const token = signed.headers.get('cf-access-jwt-assertion')
  assert.equal((await auth.readAccessUser(new Request(signed.url, { headers: { 'cf-access-jwt-assertion': `${token.slice(0, -5)}abcde` } }), { ...env, DB })).authenticated, false)
  DB.sqlite.close()
})

test('Verified claims and role names do not become public editorial names', async () => {
  const DB = await database()
  try {
    const signed = await request({ name: 'Private session identity' })
    const local = { ...env, DB, WIKI_SUPER_ADMIN_EMAIL: 'editor@example.com' }
    const first = await auth.readAccessUser(signed, local)
    assert.equal(first.name, 'Private session identity')
    assert.equal(first.role, 'super_admin')
    assert.equal(auth.displayNameForUser(first), null)
    assert.equal(DB.sqlite.prepare('SELECT display_name FROM editor_profiles').get().display_name, null)
    for (const invalid of ['editor@example.com', '192.0.2.1', '2001:db8::', 'super_admin']) {
      DB.sqlite.prepare('UPDATE editor_profiles SET display_name = ?').run(invalid)
      assert.equal(auth.displayNameForUser(await auth.readAccessUser(signed, local)), null)
    }
    DB.sqlite.prepare('UPDATE editor_profiles SET display_name = ?').run('Public signature')
    assert.equal(auth.displayNameForUser(await auth.readAccessUser(signed, local)), 'Public signature')
  } finally { DB.sqlite.close() }
})

test('Legacy revision authors recover only reliable public names and preserve safe historical credits', async () => {
  const DB = await database()
  try {
    const { readPage, listPageRevisions, readPageRevision } = await loadFunction('functions/api/_lib/d1.ts')
    DB.sqlite.exec(`
      INSERT INTO editor_profiles (id,email,display_name,role,status,created_at,updated_at) VALUES
        ('profile-one', 'OLD@example.invalid', 'Public profile', 'editor', 'active', 'now', 'now'),
        ('private-id', 'hidden@example.invalid', 'private-id', 'editor', 'active', 'now', 'now');
      INSERT INTO pages (id,slug,title,current_revision_id,created_at,updated_at) VALUES ('p','example','Example','r6','now','now');
      INSERT INTO revisions (id,page_id,revision_number,author_email,author_name,content_markdown,created_at) VALUES
        ('r1','p',1,'old@example.invalid','editor','Body','now'),
        ('r2','p',2,'old@example.invalid','Historic profile','Body','now'),
        ('r3','p',3,'old@example.invalid','Historic profile (Sugerido por Public contributor)','Body','now'),
        ('r4','p',4,'old@example.invalid','old@example.invalid (Sugerido por 192.0.2.1)','Body','now'),
        ('r5','p',5,'old@example.invalid','anonymous','Body','now'),
        ('r6','p',6,'hidden@example.invalid','private-id','Body','now');
    `)
    const local = { DB }
    const expected = [null, null, 'Public profile (Sugerido por um anônimo)', 'Historic profile (Sugerido por Public contributor)', 'Historic profile', 'Public profile']
    const summary = await readPage(local, 'example')
    const history = await listPageRevisions(local, 'example')
    const revisions = await Promise.all([6, 5, 4, 3, 2, 1].map(number => readPageRevision(local, 'example', number)))
    for (const rows of [summary.revisions, history.revisions, revisions]) {
      assert.deepEqual(rows.map(revision => revision.authorName), expected)
      assert.doesNotMatch(JSON.stringify(rows), /example\.invalid|192\.0\.2\.1|private-id|profileId|authorEmail/)
    }
  } finally { DB.sqlite.close() }
})

test('Disabled accounts and D1 failures never grant editing permissions', async () => {
  const DB = await database()
  const signed = await request()
  await auth.readAccessUser(signed, { ...env, DB })
  DB.sqlite.prepare("UPDATE editor_profiles SET status = 'disabled'").run()
  assert.equal((await auth.readAccessUser(signed, { ...env, DB })).canEdit, false)
  DB.fail = sql => sql.includes('SELECT * FROM editor_profiles')
  const failed = await auth.readAccessUser(signed, { ...env, DB })
  assert.equal(failed.canEdit, false)
  assert.equal(failed.status, 'unavailable')
  await assert.rejects(auth.requireAccessUser(signed, { ...env, DB }), { status: 503 })
  assert.equal((await auth.readAccessUser(signed, env)).canEdit, false)
  DB.sqlite.close()
})

test('Permissive mode requires an explicit flag and a local address', async () => {
  const DB = await database()
  const headers = { 'cf-access-authenticated-user-email': 'editor@example.com' }
  const remote = new Request('https://wiki.example.com/', { headers })
  const local = new Request('http://localhost/', { headers })
  assert.equal((await auth.readAccessUser(remote, { DB, ACCESS_STRICT: 'false' })).authenticated, false)
  assert.equal((await auth.readAccessUser(remote, { DB, ACCESS_STRICT: 'false', WIKI_DEV_AUTH: 'true' })).authenticated, false)
  assert.equal((await auth.readAccessUser(local, { DB, ACCESS_STRICT: 'false', WIKI_DEV_AUTH: 'true' })).access, 'development')
  DB.sqlite.close()
})

test('Failed profile promotion and missing JWT bindings deny authorization', async () => {
  const DB = await database()
  const signed = await request()
  await auth.readAccessUser(signed, { ...env, DB })
  DB.fail = sql => sql.includes('UPDATE editor_profiles SET role')
  const failed = await auth.readAccessUser(signed, { ...env, DB, WIKI_SUPER_ADMIN_EMAIL: 'editor@example.com' })
  assert.equal(failed.status, 'unavailable')
  assert.equal(failed.canEdit, false)
  assert.equal((await auth.readAccessUser(signed, { DB, ACCESS_STRICT: 'false' })).authenticated, false)
  DB.sqlite.close()
})

test.after(() => { globalThis.fetch = originalFetch })
