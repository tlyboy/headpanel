import assert from 'node:assert/strict'
import { spawn } from 'node:child_process'
import { once } from 'node:events'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'

const scriptName = 'install-tailscale.sh'
const script = await readFile(join('scripts', scriptName), 'utf8')
const next = 'node_modules/next/dist/bin/next'
const basePaths = process.argv.length > 2 ? process.argv.slice(2) : ['', '/panel']
const fixtureDir = await mkdtemp(join(tmpdir(), 'headpanel-routing-'))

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

async function probe(basePath, name, operation) {
  try {
    console.log(JSON.stringify({ basePath, name, pass: true, observed: await operation() }))
  } catch (error) {
    console.log(JSON.stringify({ basePath, name, pass: false, observed: String(error) }))
    process.exitCode = 1
  }
}

async function testBuild(basePath) {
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
    await probe(basePath, 'english login', () =>
      followLogin(origin, basePath, 'en', basePath + '/login'),
    )
    await probe(basePath, 'chinese login', () =>
      followLogin(origin, basePath, 'zh-CN', basePath + '/zh/login'),
    )
    await probe(basePath, 'localized login page', async () => {
      const response = await fetch(origin + basePath + '/zh/login', {
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      })
      await response.body?.cancel()
      assert.equal(response.status, 200)
      return response.status
    })
    await probe(basePath, 'public script download', async () => {
      const response = await fetch(scriptURL, {
        redirect: 'manual',
        signal: AbortSignal.timeout(5000),
      })
      assert.equal(response.status, 200)
      assert.ok((await response.text()) === script, 'Downloaded script differs from the source')
      return { status: response.status, matchesSource: true }
    })
  } finally {
    server.kill()
    await exited
  }
}

try {
  for (const basePath of basePaths) {
    try {
      await testBuild(basePath)
    } catch (error) {
      console.log(
        JSON.stringify({
          basePath,
          name: 'production build and startup',
          pass: false,
          observed: String(error),
        }),
      )
      process.exitCode = 1
    }
  }
} finally {
  await rm(fixtureDir, { recursive: true, force: true })
}
