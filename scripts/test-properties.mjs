import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath, pathToFileURL } from 'node:url'
import { test } from 'node:test'
import { displayTarget, legacyNodeId, routeTarget } from '../lib/audit.ts'
import { indexIpv4Routes } from '../lib/ipv4.ts'
import { psDownloadAndRun } from '../lib/ps-command.ts'
import { filterByTags } from '../app/[locale]/(dash)/dashboard/twin.ts'
import { layoutTwin } from '../app/[locale]/(dash)/dashboard/twin-layout.ts'

function seededNumbers(seed) {
  return () => {
    seed ^= seed << 13
    seed ^= seed >>> 17
    seed ^= seed << 5
    return seed >>> 0
  }
}

function ip(value) {
  return [24, 16, 8, 0].map((shift) => (value >>> shift) & 255).join('.')
}

test('indexed IPv4 lookup agrees with a first-match reference over overlapping routes', () => {
  const random = seededNumbers(0x52ac155)
  for (let sample = 0; sample < 120; sample++) {
    const routes = indexIpv4Routes()
    const anchor = random()
    const entries = []
    for (let i = 0; i < 50; i++) {
      const address = i % 2 === 0 ? anchor : random()
      const prefixLength = random() % 33
      const shift = BigInt(32 - prefixLength)
      routes.add(`${ip(address)}/${prefixLength}`, i)
      entries.push({ prefix: BigInt(address) >> shift, shift, value: i })
    }
    routes.add('10.256.0.1/16', 'out of range')
    routes.add('10.0.0.0/33', 'bad mask')
    routes.add('not a CIDR', 'malformed')
    assert.equal(routes.find('10.0.0.256'), undefined)
    for (const address of [anchor, 0, 0xffffffff, ...Array.from({ length: 20 }, random)]) {
      const expected = entries.find(({ prefix, shift }) => BigInt(address) >> shift === prefix)
      assert.equal(
        routes.find(ip(address)),
        expected?.value,
        `sample ${sample}, address ${ip(address)}`,
      )
    }
  }
})

const tags = ['blue', 'green', 'red']
const devices = Array.from({ length: 8 }, (_, id) => ({
  id: String(id),
  tags: tags.filter((_, bit) => id & (1 << bit)),
}))

test('multiple tags require intersection and keep only gateways of visible devices', () => {
  const site = { nodes: devices, gateways: devices.map(({ id }) => ({ id })), key: 'one' }
  for (let mask = 0; mask < 8; mask++) {
    const selected = tags.filter((_, bit) => mask & (1 << bit))
    const expected = devices.filter(({ id }) => (Number(id) & mask) === mask).map(({ id }) => id)
    const [visible] = filterByTags({ sites: [site] }, selected).sites
    assert.deepEqual(visible?.nodes.map(({ id }) => id) ?? [], expected)
    assert.deepEqual(visible?.gateways.map(({ id }) => id) ?? [], expected)
  }
  assert.deepEqual(filterByTags({ sites: [site] }, ['missing']), { sites: [] })
})

test('device rows have room for tall models at generated site sizes and viewports', () => {
  for (const count of [5, 16, 29, 80, 201]) {
    const site = {
      nodes: Array.from({ length: count }, (_, id) => ({ id })),
      gateways: [],
      key: 'one',
    }
    for (const viewport of [
      { width: 360, height: 420 },
      { width: 1512, height: 600 },
    ]) {
      const [placed] = layoutTwin([site], viewport).sites
      const rows = [...new Set(placed.nodes.map(({ z }) => z))].sort((a, b) => a - b)
      assert.ok(rows.length > 1)
      for (let i = 1; i < rows.length; i++) {
        const spacing = rows[i] - rows[i - 1]
        assert.ok(spacing >= 3.3 - 1e-9, `row separation ${spacing} at ${count} devices`)
      }
    }
  }
})

test('audit route targets preserve identity while resolving historical IDs', () => {
  const random = seededNumbers(0x8846684)
  for (let sample = 0; sample < 100; sample++) {
    const id = String(random())
    const cidr = ip(random()) + '/24'
    const givenName = `Node ${sample} 測試`
    const reported = routeTarget({ id, givenName }, cidr)
    const names = new Map([[id, givenName]])
    assert.equal(reported, `${givenName} (#${id}) ${cidr}`)
    for (const action of ['route.approve', 'route.revoke', 'route.makePrimary']) {
      assert.equal(legacyNodeId(action, id + ':' + cidr), id)
      assert.equal(displayTarget(action, id + ':' + cidr, names), reported)
      assert.equal(displayTarget(action, reported, new Map([[id, 'renamed']])), reported)
      assert.equal(displayTarget(action, id + ':' + cidr, new Map()), id + ':' + cidr)
    }
  }
})

function messageKeys(value, parent = '') {
  return Object.entries(value).flatMap(([key, child]) => {
    const path = parent + key
    return typeof child === 'string' ? [path] : messageKeys(child, path + '.')
  })
}

test('every locale supplies an aligned set of messages and the active-language label', async () => {
  const directory = new URL('../messages/', import.meta.url)
  const locales = (await readdir(directory)).filter((name) => name.endsWith('.json'))
  const catalogues = await Promise.all(
    locales.map(async (name) => {
      return JSON.parse(await readFile(new URL(name, directory), 'utf8'))
    }),
  )
  for (const catalogue of catalogues) {
    assert.equal(typeof catalogue.language.current, 'string', 'active-language label')
    assert.ok(catalogue.language.current.trim())
    assert.deepEqual(messageKeys(catalogue).sort(), messageKeys(catalogues[0]).sort())
  }
})

test('all generated PowerShell downloads select TLS 1.2 before invocation', () => {
  for (const file of [
    'install-tailscale.ps1',
    'uninstall-tailscale.ps1',
    'uninstall-zerotier.ps1',
  ]) {
    for (const args of [undefined, '-Quiet']) {
      const url = `https://panel.example.test/api/scripts/${file}`
      const command = psDownloadAndRun(url, file, args)
      const [tls, download, invoke] = command.split('; ')
      assert.match(tls, /SecurityProtocol\s+-bor\s+3072$/)
      assert.equal(download, `iwr ${url} -UseBasicParsing -OutFile $env:TEMP\\${file}`)
      assert.equal(invoke, `& $env:TEMP\\${file}${args ? ' ' + args : ''}`)
    }
  }
})

test('audit cursors visit every matching row and resolve flat, dotted action keys', async (t) => {
  const fixture = await mkdtemp(join(tmpdir(), 'headpanel-audit-test-'))
  const root = fileURLToPath(new URL('../', import.meta.url))
  const previousDatabase = process.env.DATABASE_URL
  process.env.DATABASE_URL = join(fixture, 'audit.sqlite')
  t.after(async () => {
    if (previousDatabase === undefined) delete process.env.DATABASE_URL
    else process.env.DATABASE_URL = previousDatabase
    await rm(fixture, { recursive: true, force: true })
  })
  const { auditActions } = JSON.parse(
    await readFile(new URL('../messages/en.json', import.meta.url), 'utf8'),
  )
  const stubs = new Map([
    ['server-only', 'export {}'],
    ['next/server', 'export function after() {}'],
    [
      'next-intl/server',
      'export const getMessages = async () => (' + JSON.stringify({ auditActions }) + ')',
    ],
  ])
  const hooks = registerHooks({
    resolve(spec, context, next) {
      if (stubs.has(spec)) {
        return {
          url: 'data:text/javascript,' + encodeURIComponent(stubs.get(spec)),
          shortCircuit: true,
        }
      }
      if (spec.startsWith('@/')) {
        const path = join(root, spec.slice(2))
        return next(
          pathToFileURL(existsSync(path + '.ts') ? path + '.ts' : join(path, 'index.ts')).href,
          context,
        )
      }
      if (spec.startsWith('./') && context.parentURL.startsWith('file:')) {
        const path = fileURLToPath(new URL(spec + '.ts', context.parentURL))
        if (existsSync(path)) return next(pathToFileURL(path).href, context)
      }
      return next(spec, context)
    },
  })
  let sqlite
  try {
    const { getDb } = await import('../lib/db/index.ts')
    const { auditTotal, loadAuditBatch } = await import('../lib/audit-list.ts')
    sqlite = getDb().$client
    const insert = sqlite.prepare('INSERT INTO audit_log (id, action, detail) VALUES (?, ?, ?)')
    const actions = ['login.success', 'route.approve', 'policy.allowSubnet']
    const rows = Array.from({ length: 235 }, (_, index) => {
      const id = index + 1
      return {
        id,
        action: actions[index % actions.length],
        detail: id % 2 ? 'odd-group' : 'even-group',
      }
    })
    sqlite.exec('BEGIN')
    for (const { id, action, detail } of rows) insert.run(id, action, detail)
    sqlite.exec('COMMIT')

    for (const query of ['', 'odd-group', 'even-group']) {
      const filters = { q: query, action: '', range: '' }
      const expected = rows.filter(({ detail }) => detail.includes(query)).reverse()
      const actual = []
      let cursor
      for (let page = 0; page < 4; page++) {
        const batch = await loadAuditBatch(filters, cursor)
        actual.push(...batch.rows)
        if (batch.next === null) break
        if (cursor !== undefined) assert.ok(batch.next < cursor)
        cursor = batch.next
      }
      assert.equal(auditTotal(filters), expected.length)
      assert.deepEqual(
        actual.map(({ id, action }) => [id, action]),
        expected.map(({ id, action }) => [id, auditActions[action]]),
      )
    }
  } finally {
    sqlite?.close()
    hooks.deregister()
  }
})
