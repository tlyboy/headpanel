import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { after, afterEach, before, test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

const root = fileURLToPath(new URL('../', import.meta.url))
const apiKey = 'subnet-acl-test'
const route = '192.0.2.0/24'
const existing = '198.51.100.0/24'
const ipv6 = '2001:db8:120::/64'
const [fallback, blue, green, outsider] = ['tag:default', 'tag:blue', 'tag:green', 'tag:unrelated']

const rule = (src, dst) => ({ action: 'accept', src, dst })
const base = () => ({
  tagOwners: Object.fromEntries([fallback, blue, green, outsider].map((t) => [t, ['fixture@']])),
  hosts: { testhost: '203.0.113.5' },
  groups: { 'group:handwritten': ['fixture@'] },
  acls: [
    rule([fallback], [fallback + ':*']),
    rule([blue], [blue + ':*', existing + ':443']),
    rule([green], [green + ':*']),
    rule([outsider], [outsider + ':*', '203.0.113.0/24:53']),
    rule([blue, outsider], ['testhost:22']),
    // A second rule for the same source tag, with no self-access destination.
    rule([blue], ['testhost:443']),
  ],
})
const node = (id, tags, approvedRoutes = []) => ({
  id,
  givenName: 'fixture-' + id,
  tags,
  approvedRoutes,
})
const withDestination = (original, indices, cidr) => {
  const expected = structuredClone(original)
  for (const index of indices) {
    const dst = expected.acls[index].dst
    if (!dst.includes(cidr + ':*')) dst.push(cidr + ':*')
  }
  return expected
}

const stubs = new Map([
  ['server-only', 'export {}'],
  ['next/cache', 'export const revalidatePath = () => {}'],
  [
    'next-intl/server',
    'export const getTranslations = async () => (key, fields) => key + (fields ? ": " + fields.reason : "")',
  ],
  ['@/lib/auth', 'export const requireSession = async () => ({ sub: 1, role: "super" })'],
  ['@/lib/db', 'export const auditAfter = () => {}'],
])
const hooks = registerHooks({
  resolve(spec, context, nextResolve) {
    const stub = stubs.get(spec)
    if (stub !== undefined) {
      return { url: 'data:text/javascript,' + encodeURIComponent(stub), shortCircuit: true }
    }
    if (spec.startsWith('@/')) {
      return nextResolve(pathToFileURL(join(root, spec.slice(2) + '.ts')).href, context)
    }
    return nextResolve(spec, context)
  },
})

let fixture
let fixtureDir
let policyPath
let approve
let revoke
let addTag
let updateBaselineAndApply
const server = createServer(async (request, response) => {
  const reply = (status, body) => {
    response.writeHead(status, { 'content-type': 'application/json' })
    response.end(JSON.stringify(body))
  }
  if (request.headers.authorization !== `Bearer ${apiKey}`) {
    return reply(401, { error: 'unexpected authorization' })
  }
  const { method, url } = request
  if (method === 'GET' && url === '/api/v1/node') {
    return reply(200, { nodes: [...fixture.nodes.values()] })
  }
  const matched = /^\/api\/v1\/node\/([0-9]+)(\/approve_routes)?$/.exec(url)
  if (method === 'GET' && matched && !matched[2] && fixture.nodes.has(matched[1])) {
    return reply(200, { node: fixture.nodes.get(matched[1]) })
  }
  let raw = ''
  for await (const chunk of request) raw += chunk
  if (method === 'POST' && matched?.[2] && fixture.nodes.has(matched[1])) {
    const { routes } = JSON.parse(raw)
    fixture.routeWrites.push({ id: matched[1], routes })
    fixture.nodes.get(matched[1]).approvedRoutes = routes
    return reply(200, {})
  }
  if (method === 'PUT' && url === '/api/v1/policy') {
    const { policy } = JSON.parse(raw)
    fixture.policyWrites.push(JSON.parse(policy))
    const status = await fixture.policyStatus?.(fixture.policyWrites.length)
    if (fixture.rejectPolicy || status === 503) {
      return reply(503, { error: 'fixture policy service unavailable' })
    }
    return reply(200, {})
  }
  fixture.unexpected.push({ method, url })
  return reply(404, { error: 'unhandled fixture request' })
})
before(async () => {
  fixtureDir = await mkdtemp(join(tmpdir(), 'headpanel-subnet-acl-'))
  policyPath = join(fixtureDir, 'baseline.json')

  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  process.env.HEADSCALE_API_URL = `http://127.0.0.1:${server.address().port}`
  process.env.HEADSCALE_API_KEY = apiKey
  process.env.HEADPANEL_POLICY_BASELINE = policyPath

  const actions = await import('../app/[locale]/(dash)/subnets/actions.ts')
  approve = actions.approveRouteAction
  revoke = actions.revokeRouteAction
  const policy = await import('../lib/policy.ts')
  addTag = policy.addTag
  updateBaselineAndApply = policy.updateBaselineAndApply
})

afterEach(() => {
  assert.deepEqual(fixture?.unexpected ?? [], [], 'unexpected Headscale REST requests')
})

after(async () => {
  hooks.deregister()
  try {
    if (server.listening) {
      const closed = once(server, 'close')
      server.close()
      await closed
    }
  } finally {
    if (fixtureDir) await rm(fixtureDir, { recursive: true, force: true })
  }
})

const rawFile = () => readFile(policyPath, 'utf8')
async function reset(policy, nodes) {
  fixture = {
    nodes: new Map(nodes.map((n) => [n.id, n])),
    routeWrites: [],
    policyWrites: [],
    unexpected: [],
    rejectPolicy: false,
  }
  const raw = typeof policy === 'string' ? policy : JSON.stringify(policy) + '\n'
  await writeFile(policyPath, raw)
  return raw
}
async function expectPolicy(policy) {
  assert.deepEqual(fixture.policyWrites, [policy], 'exactly one PUT of the full expected policy')
  assert.deepEqual(JSON.parse(await rawFile()), policy, 'persisted full baseline')
}
const writes = (id, routes) => [{ id, routes }]

test('single group is isolated and other approved routes survive', async () => {
  const original = base()
  await reset(original, [node('1', [green], [existing])])
  assert.deepEqual(await approve('1', route), { ok: true })
  assert.deepEqual(fixture.routeWrites, writes('1', [existing, route]))
  await expectPolicy(withDestination(original, [2], route))
})

test('IPv6 approval updates every single-tag rule, including rules without self-access', async () => {
  const original = base()
  await reset(original, [node('1', [blue, green, blue])])
  assert.deepEqual(await approve('1', ipv6), { ok: true })
  assert.deepEqual(fixture.routeWrites, writes('1', [ipv6]))
  await expectPolicy(withDestination(original, [1, 2, 5], ipv6))
})

test('partially present ACL and repeat approval are idempotent', async () => {
  const partial = withDestination(base(), [1], route)
  await reset(partial, [node('1', [blue, green], [existing, route])])
  assert.deepEqual(await approve('1', route), { ok: true })
  assert.deepEqual(await approve('1', route), { ok: true })
  assert.deepEqual(fixture.routeWrites, [])
  await expectPolicy(withDestination(partial, [1, 2, 5], route))
})

test('fallback for empty, missing, or unmatched tags', async () => {
  for (const tags of [[], undefined, ['tag:missing']]) {
    const original = base()
    await reset(original, [node('1', tags)])
    assert.deepEqual(await approve('1', route), { ok: true })
    assert.deepEqual(fixture.routeWrites, writes('1', [route]))
    await expectPolicy(withDestination(original, [0], route))
  }
})

test('revoke preserves access while a backup remains approved', async () => {
  const original = withDestination(base(), [1, 2, 5], route)
  const before = await reset(original, [
    node('1', [blue], [existing, route]),
    node('2', [green], [route]),
  ])
  assert.deepEqual(await revoke('1', route), { ok: true })
  assert.deepEqual(fixture.routeWrites, writes('1', [existing]))
  assert.deepEqual(fixture.policyWrites, [])
  assert.equal(await rawFile(), before)
  assert.deepEqual(fixture.nodes.get('2').approvedRoutes, [route])
})

test('last revoke removes the subnet even from rules without self-access', async () => {
  const original = base()
  original.acls[2].dst.push('192.0.2.0/25:*', '192.0.0.0/16:*', '192.0.2.0/24:443')
  const staged = withDestination(original, [0, 1, 2, 5], route)
  await reset(staged, [
    node('1', [blue, green], [existing, route]),
    node('2', [outsider], [existing]),
  ])
  assert.deepEqual(await revoke('1', route), { ok: true })
  assert.deepEqual(fixture.routeWrites, writes('1', [existing]))
  await expectPolicy(original)
})

test('failed policy deployment restores bytes and retry repairs the approved route', async () => {
  const original = base()
  const before = await reset('  ' + JSON.stringify(original, null, 4) + '\n\n', [
    node('1', [green], [existing]),
  ])
  fixture.rejectPolicy = true
  const first = await approve('1', route)
  assert.equal(first.ok, false)
  assert.match(first.error, /routeApprovedAclFailed.+503/)
  assert.equal(await rawFile(), before)
  assert.deepEqual(fixture.nodes.get('1').approvedRoutes, [existing, route])
  assert.deepEqual(fixture.routeWrites, writes('1', [existing, route]))
  assert.equal(fixture.policyWrites.length, 1)
  fixture.policyWrites = []
  fixture.rejectPolicy = false
  assert.deepEqual(await approve('1', route), { ok: true })
  assert.deepEqual(fixture.routeWrites, writes('1', [existing, route]))
  await expectPolicy(withDestination(original, [2], route))
})

test('empty ACL and malformed baseline fail closed', async () => {
  for (const invalid of [{ ...base(), acls: [] }, '{ malformed JSON\n']) {
    const before = await reset(invalid, [node('1', [blue])])
    const result = await approve('1', route)
    assert.equal(result.ok, false)
    assert.match(result.error, /routeApprovedAclFailed/)
    assert.deepEqual(fixture.routeWrites, writes('1', [route]))
    assert.deepEqual(fixture.policyWrites, [])
    assert.equal(await rawFile(), before)
  }
})

test('rotating the policy order preserves every matching tag rule through approve and revoke', async () => {
  const original = base()
  const aclCount = original.acls.length
  for (let offset = 0; offset < aclCount; offset++) {
    const policy = {
      ...original,
      acls: [...original.acls.slice(offset), ...original.acls.slice(0, offset)],
    }
    for (const cidr of [route, ipv6]) {
      const expected = withDestination(
        policy,
        [1, 5].map((index) => (index + aclCount - offset) % aclCount),
        cidr,
      )
      await reset(policy, [node('1', [blue], [existing])])
      assert.deepEqual(await approve('1', cidr), { ok: true })
      await expectPolicy(expected)

      fixture.policyWrites = []
      assert.deepEqual(await revoke('1', cidr), { ok: true })
      await expectPolicy(policy)
      assert.deepEqual(fixture.routeWrites, [
        { id: '1', routes: [existing, cidr] },
        { id: '1', routes: [existing] },
      ])
    }
  }
})

test('a failed policy request cannot roll back another request that was already waiting', async () => {
  const original = base()
  await reset(original, [])
  const receivingFirstPut = Promise.withResolvers()
  const releaseFirstPut = Promise.withResolvers()
  fixture.policyStatus = async (count) => {
    if (count !== 1) return 200
    receivingFirstPut.resolve()
    await releaseFirstPut.promise
    return 503
  }

  const first = assert.rejects(
    updateBaselineAndApply(addTag('tag:transaction-a', 'fixture@')),
    /503/,
  )
  await receivingFirstPut.promise
  const second = updateBaselineAndApply(addTag('tag:transaction-b', 'fixture@'))
  releaseFirstPut.resolve()
  await first
  assert.equal(await second, true)

  const expected = structuredClone(original)
  expected.tagOwners['tag:transaction-b'] = ['fixture@']
  expected.acls.push(rule(['tag:transaction-b'], ['tag:transaction-b:*']))
  assert.deepEqual(
    fixture.policyWrites.at(-1),
    expected,
    'remote policy from the successful request',
  )
  assert.deepEqual(
    JSON.parse(await rawFile()),
    expected,
    'local baseline from the successful request',
  )
})
