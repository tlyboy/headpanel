import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { SignJWT } from 'jose'
import { URI } from 'otpauth'
import { test, vi, beforeAll, afterAll, beforeEach } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/server', () => ({ after: () => {} }))
vi.mock('next-intl/server', () => ({}))
vi.mock('@/i18n/navigation', () => ({}))
let token
vi.mock('next/headers', () => ({
  cookies: async () => ({
    get: () => ({ value: token }),
    set: (_, value) => {
      token = value
    },
    delete: () => {
      token = undefined
    },
  }),
}))
const user = 'fixture'
const password = 'test-password'
let auth, sql, dir
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'panel-auth-'))
  vi.stubEnv('DATABASE_URL', join(dir, 'db'))
  vi.stubEnv('HEADPANEL_KEY_FILE', '')
  vi.stubEnv('SESSION_SECRET', crypto.randomUUID())
  vi.stubEnv('ADMIN_USERNAME', user)
  vi.stubEnv('ADMIN_PASSWORD', password)
  auth = await import('../lib/auth.ts')
  sql = (await import('../lib/db/index.ts')).getDb().$client
  vi.useFakeTimers({ toFake: ['Date'] })
})
beforeEach(() => {
  token = undefined
  sql.exec('DELETE FROM panel_sessions; DELETE FROM panel_factors; DELETE FROM login_limits')
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'))
})
afterAll(async () => {
  vi.useRealTimers()
  vi.unstubAllEnvs()
  sql?.close()
  await rm(dir, { recursive: true, force: true })
})
const advance = (ms) => vi.setSystemTime(Date.now() + ms)
async function login(code = '') {
  assert.deepEqual(await auth.signIn(user, password, code), { ok: true })
  const s = await auth.getSession()
  assert.equal(s?.sub, user)
  return s
}
test('failed attempts are bounded per account and expire after five minutes', async () => {
  for (let i = 0; i < 8; i++) {
    assert.equal((await auth.signIn(user, 'bad', '')).error, 'invalid')
    await auth.signIn('unknown' + i, 'bad', '')
  }
  assert.equal(sql.prepare('SELECT count(*) n FROM login_limits').get().n, 2)
  advance(299999)
  assert.equal((await auth.signIn(user, password, '')).error, 'limited')
  advance(1)
  await login()
})
test('background reads cannot extend idle expiry or revive a revoked session', async () => {
  const s = await login()
  advance(1700000)
  assert.ok(auth.touchSession(s))
  advance(1799999)
  assert.ok(await auth.getSession())
  advance(1)
  assert.equal(await auth.getSession(), null)
  assert.equal(auth.touchSession(s), false)
  await login()
  const saved = token
  await auth.destroySession()
  token = saved
  assert.equal(await auth.getSession(), null)
})
test('old cookies cannot be imported again after logout or account revocation', async () => {
  auth.ensureSeedAdmin()
  const legacy = () =>
    new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setSubject(user)
      .setIssuedAt()
      .setExpirationTime('7d')
      .sign(new TextEncoder().encode(process.env.SESSION_SECRET))
  token = await legacy()
  const saved = token
  assert.ok(await auth.getSession())
  await auth.destroySession()
  token = saved
  assert.equal(await auth.getSession(), null)
  advance(1000)
  const unseen = await legacy()
  const s = await login()
  assert.deepEqual(auth.changeSecurity(s, 'revoke', password, ''), {})
  assert.ok(await auth.getSession())
  token = unseen
  assert.equal(await auth.getSession(), null)
})
test('enrollment is session-bound and expires without changing password-only access', async () => {
  const first = await login()
  const { uri } = auth.changeSecurity(first, 'begin', password, '')
  const app = URI.parse(uri)
  const second = await login()
  assert.equal(auth.changeSecurity(second, 'confirm', '', app.generate()).error, 'invalid')
  advance(600000)
  assert.equal(auth.changeSecurity(first, 'confirm', '', app.generate()).error, 'invalid')
  await login()
})
test('MFA and recovery codes are single-use, sealed at rest and revoke other sessions', async () => {
  const { sealKey, openKey } = await import('../lib/key-vault.ts')
  const enrollment = crypto.randomUUID()
  sql
    .prepare('INSERT INTO preauth_keys(headscale_id,key) VALUES(?,?)')
    .run('7', sealKey('7', enrollment))
  sql
    .prepare(
      "INSERT INTO node_meta(headscale_id,status,approved_by,note) VALUES('7','approved',?,'existing')",
    )
    .run(user)
  const snapshot = () => ({
    nodes: sql.prepare('SELECT * FROM node_meta').all(),
    keys: sql.prepare('SELECT * FROM preauth_keys').all(),
    admins: sql.prepare('SELECT * FROM admins').all(),
  })
  const old = await login()
  const before = snapshot()
  const s = await login()
  const { uri } = auth.changeSecurity(s, 'begin', password, '')
  const app = URI.parse(uri)
  const code = app.generate()
  const { codes } = auth.changeSecurity(s, 'confirm', '', code)
  assert.equal(codes.length, 8)
  assert.equal(auth.touchSession(old), false)
  assert.ok(await auth.getSession())
  const row = sql.prepare('SELECT * FROM panel_factors').get()
  assert.ok(row.secret.startsWith('hp:v1:'))
  assert.ok(!JSON.stringify(row).includes(app.secret.base32))
  assert.ok(!row.recovery.includes(codes[0]))
  for (const value of ['', code])
    assert.equal((await auth.signIn(user, password, value)).error, 'invalid')
  advance(30000)
  await login(app.generate())
  const outcomes = await Promise.all([1, 2].map(() => auth.signIn(user, password, codes[0])))
  assert.equal(outcomes.filter((r) => r.ok).length, 1)
  const current = await auth.getSession()
  assert.equal(auth.changeSecurity(current, 'disable', 'wrong', codes[1]).error, 'invalid')
  assert.deepEqual(auth.changeSecurity(current, 'disable', password, codes[1]), {})
  assert.equal(auth.touchSession(s), false)
  await login()
  await auth.destroySession()
  assert.deepEqual(snapshot(), before)
  assert.equal(openKey('7', snapshot().keys[0].key), enrollment)
})

test('activity never extends the absolute seven-day deadline', async () => {
  const session = await login()
  for (let step = 1; step < 7 * 24 * 3; step++) {
    advance(20 * 60000)
    assert.ok(auth.touchSession(session))
  }
  advance(20 * 60000)
  assert.equal(auth.touchSession(session), false)
  assert.equal(await auth.getSession(), null)
})
