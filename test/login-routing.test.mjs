import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { test } from 'vitest'
import Database from 'better-sqlite3'
import { SignJWT } from 'jose'

const scriptName = 'install-tailscale.sh'
const script = await readFile(join('scripts', scriptName), 'utf8')
const next = 'node_modules/next/dist/bin/next'

async function availablePort() {
  const listener = createServer().listen(0, 'localhost')
  await once(listener, 'listening')
  const { port } = listener.address()
  listener.close()
  await once(listener, 'close')
  return port
}

async function followLogin(origin, basePath, language, expectedPath) {
  let url = new URL(basePath || '/', origin)
  const hops = []
  for (let i = 0; i <= 5; i++) {
    assert.equal(url.origin, origin)
    assert.ok(url.pathname === basePath || url.pathname.startsWith(basePath + '/'))
    const response = await fetch(url, {
      headers: { 'accept-language': language },
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    const location = response.headers.get('location')
    hops.push([url.pathname, response.status, location && new URL(location, url).pathname])
    await response.body?.cancel()
    try {
      if (response.status < 300 || response.status >= 400) {
        assert.equal(response.status, 200)
        assert.equal(url.pathname, expectedPath)
        return hops
      }
      assert.ok(location)
      url = new URL(location, url)
    } catch (error) {
      throw new Error(JSON.stringify(hops), { cause: error })
    }
  }
  throw new Error(`Too many redirects: ${JSON.stringify(hops)}`)
}

async function testBuild(basePath, fixtureDir) {
  const env = {
    ...process.env,
    HEADPANEL_BASE_PATH: basePath,
    HEADSCALE_API_URL: 'http://127.0.0.1:1',
    HEADSCALE_API_KEY: 'fixture',
    HEADSCALE_HOST_CONTROL: 'false',
    DATABASE_URL: join(fixtureDir, 'panel.sqlite'),
    SESSION_SECRET: 'local-routing-test-session-secret',
    ADMIN_USERNAME: 'fixture',
    ADMIN_PASSWORD: 'fixture',
    NEXT_TELEMETRY_DISABLED: '1',
  }

  const build = spawn(process.execPath, [next, 'build'], { env, stdio: ['ignore', 2, 2] })
  const [status] = await once(build, 'exit')
  assert.equal(status, 0, `Next.js build failed for ${basePath || '/'}`)

  const port = await availablePort()
  const origin = `http://localhost:${port}`
  const server = spawn(process.execPath, [next, 'start', '-H', 'localhost', '-p', String(port)], {
    env,
    stdio: ['ignore', 2, 2],
  })
  const exited = once(server, 'exit')

  try {
    const scriptURL = `${origin}${basePath}/api/scripts/${scriptName}`
    let ready = false
    for (let i = 0; i < 100 && server.exitCode === null; i++) {
      try {
        const response = await fetch(origin, {
          redirect: 'manual',
          signal: AbortSignal.timeout(1000),
        })
        await response.body?.cancel()
        ready = true
        break
      } catch {
        await delay(100)
      }
    }
    assert.ok(ready, 'Production server did not start')
    await followLogin(origin, basePath, 'en', basePath + '/login')
    await followLogin(origin, basePath, 'zh-CN', basePath + '/zh/login')

    const localizedLogin = await fetch(origin + basePath + '/zh/login', {
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    const loginHtml = await localizedLogin.text()
    const loginForm = loginHtml.match(/<form\b[^>]*id="login"[^>]*>.*?<\/form>/s)?.[0]
    assert.ok(loginForm)
    assert.match(loginForm, /<form\b[^>]*method="post"/i)
    for (const hint of ['username', 'current-password', 'one-time-code']) {
      assert.ok(loginForm.toLowerCase().includes('autocomplete="' + hint + '"'))
    }
    assert.equal(localizedLogin.status, 200)

    assert.equal(localizedLogin.headers.get('x-powered-by'), null)
    assert.equal(localizedLogin.headers.get('x-frame-options'), 'DENY')
    assert.equal(localizedLogin.headers.get('x-content-type-options'), 'nosniff')
    assert.match(localizedLogin.headers.get('content-security-policy'), /frame-ancestors 'none'/)
    assert.equal(localizedLogin.headers.get('referrer-policy'), 'strict-origin-when-cross-origin')
    assert.match(localizedLogin.headers.get('permissions-policy'), /camera=\(\)/)
    const db = new Database(env.DATABASE_URL)
    try {
      db.exec(`CREATE TABLE IF NOT EXISTS admins (
        id INTEGER PRIMARY KEY AUTOINCREMENT, username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL, created_at TEXT NOT NULL DEFAULT (current_timestamp)
      )`)
      db.prepare('INSERT INTO admins(username,password_hash) VALUES (?,?)').run('fixture', 'unused')
    } finally {
      db.close()
    }
    const legacy = await new SignJWT({})
      .setProtectedHeader({ alg: 'HS256' })
      .setIssuedAt()
      .setSubject('fixture')
      .setExpirationTime('7d')
      .sign(new TextEncoder().encode(env.SESSION_SECRET))
    const security = await fetch(origin + basePath + '/zh/security', {
      headers: { cookie: 'hs_session=' + legacy },
      signal: AbortSignal.timeout(5000),
    })
    const forms = (await security.text()).match(/<form\b[^>]*>.*?<\/form>/gs) ?? []
    for (const [label, id] of [
      ['生成绑定二维码', 'two-factor'],
      ['退出其他会话', 'revoke-sessions'],
    ]) {
      const form = forms.find((content) => content.includes(label))
      assert.ok(form, 'Missing security form ' + label)
      assert.ok(form.startsWith('<form ') && form.split('>')[0].includes('id="' + id + '"'))
      assert.match(form, /<form\b[^>]*method="post"/i)
      assert.match(form, /<input\b(?=[^>]*autocomplete="username")(?=[^>]*value="fixture")[^>]*>/i)
      assert.match(form, /<input\b[^>]*autocomplete="current-password"/i)
      assert.match(form, /<button\b[^>]*type="submit"/)
    }

    const download = await fetch(scriptURL, {
      redirect: 'manual',
      signal: AbortSignal.timeout(5000),
    })
    assert.equal(download.status, 200)
    assert.equal(await download.text(), script, 'Downloaded script differs from the source')
  } finally {
    server.kill()
    await exited
  }
}

test.each([
  { label: 'the root', basePath: '' },
  { label: '/panel', basePath: '/panel' },
])(
  'serves localized login and public downloads under $label',
  { timeout: 180_000 },
  async ({ basePath }) => {
    const fixtureDir = await mkdtemp(join(tmpdir(), 'headpanel-routing-'))
    try {
      await testBuild(basePath, fixtureDir)
    } finally {
      await rm(fixtureDir, { recursive: true, force: true })
    }
  },
)
