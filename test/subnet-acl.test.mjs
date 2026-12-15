import assert from 'node:assert/strict'
import { once } from 'node:events'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, afterEach, beforeAll, test, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: () => {} }))
vi.mock('next-intl/server', () => ({
  getTranslations: async () => (key, fields) => (fields ? key + ': ' + fields.reason : key),
}))
vi.mock('@/lib/auth', () => ({ requireSession: async () => ({ sub: 1, role: 'super' }) }))
vi.mock('@/lib/db', () => ({ auditAfter: () => {} }))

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
    if (fixture.onRouteWrite && !(await fixture.onRouteWrite(matched[1], routes))) {
      return reply(503, { error: 'route rejected' })
    }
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
beforeAll(async () => {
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

afterAll(async () => {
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
  const { loadBaseline } = await import('../lib/policy.ts')
  const visible = loadBaseline()
  const second = updateBaselineAndApply(addTag('tag:transaction-b', 'fixture@'))
  releaseFirstPut.resolve()
  await first
  assert.equal(await second, true)
  assert.deepEqual(visible, original)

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

test('subnet editor reads and replaces only declared single-tag grants across all routers', async () => {
  const { setSubnetTagsAction } = await import('../app/[locale]/(dash)/subnets/actions.ts')
  const { subnetAccess } = await import('../lib/policy.ts')
  const original = withDestination(base(), [2, 4], route)
  original.acls.push(rule(['100.64.0.23'], [route + ':*']))
  original.acls[1].dst.push(route + ':443')
  await reset(original, [node('1', [green], [route]), node('2', [green], [route])])
  assert.deepEqual(subnetAccess(original, route).selected, [green])
  assert.deepEqual(await setSubnetTagsAction(route, [green], [blue]), { ok: true })
  const expected = withDestination(original, [1, 5], route)
  expected.acls[2].dst.pop()
  await expectPolicy(expected)
  assert.deepEqual(subnetAccess(JSON.parse(await rawFile()), route).selected, [blue])
  assert.equal((await setSubnetTagsAction(route, [green], [])).ok, false)
  assert.deepEqual(await setSubnetTagsAction(route, [blue], [blue]), { ok: true })
  await expectPolicy(expected)
  fixture.policyWrites = []
  assert.deepEqual(await setSubnetTagsAction(route, [blue], []), { ok: true })
  original.acls[2].dst.pop()
  await expectPolicy(original)
  assert.deepEqual(fixture.routeWrites, [])
})

test('subnet editor rejects unapproved routes and unmanaged tags and rolls back failed saves', async () => {
  const { setSubnetTagsAction } = await import('../app/[locale]/(dash)/subnets/actions.ts')
  const original = base()
  original.tagOwners['tag:orphan'] = ['fixture@']
  const raw = await reset(original, [node('1', [green], [route])])
  for (const [cidr, tags] of [
    [existing, [blue]],
    [route, ['tag:unknown']],
    [route, ['tag:orphan']],
    [route, 'bad'],
  ]) {
    assert.equal((await setSubnetTagsAction(cidr, [], tags)).ok, false)
  }
  assert.deepEqual(fixture.policyWrites, [])
  fixture.rejectPolicy = true
  assert.equal((await setSubnetTagsAction(route, [], [blue])).ok, false)
  assert.equal(fixture.policyWrites.length, 1)
  assert.equal(await rawFile(), raw)
})

test('overlapping approvals preserve both routes and both grants on one node', async () => {
  await reset(base(), [node('1', [blue])])
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  fixture.onRouteWrite = async (_id, routes) => {
    if (routes.length === 1 && routes.includes(route)) {
      entered.resolve()
      await release.promise
    }
    return true
  }
  const first = approve('1', route)
  await entered.promise
  const second = approve('1', ipv6)
  await new Promise((resolve) => setTimeout(resolve, 40))
  release.resolve()
  assert.deepEqual(await Promise.all([first, second]), [{ ok: true }, { ok: true }])
  assert.deepEqual(fixture.nodes.get('1').approvedRoutes, [route, ipv6])
  assert.deepEqual(
    JSON.parse(await rawFile()),
    withDestination(withDestination(base(), [1, 5], route), [1, 5], ipv6),
  )
})

test('a failed standby restore cannot report success or block subsequent operations', async () => {
  const { makePrimaryAction } = await import('../app/[locale]/(dash)/subnets/actions.ts')
  const target = node('1', [blue], [route])
  await reset(base(), [target, node('2', [green], [route, existing]), node('3', [green], [route])])
  fixture.onRouteWrite = async (id, routes) => {
    target.subnetRoutes = [route]
    return !(id === '2' && routes.includes(route))
  }
  const result = await makePrimaryAction(route, '1')
  assert.equal(result.ok, false)
  assert.match(result.error, /standbyRestoreFailed/)
  assert.deepEqual(fixture.nodes.get('3').approvedRoutes, [route])
  fixture.onRouteWrite = undefined
  assert.deepEqual(await approve('2', route), { ok: true })
})

test('malformed ACL shapes degrade to a policy error and never write', async () => {
  const { loadBaseline, PolicyBaselineError } = await import('../lib/policy.ts')
  for (const invalid of [
    { acls: {} },
    { acls: [null] },
    { acls: [{ action: 'accept', src: 'tag:blue', dst: [] }] },
    { tagOwners: [] },
  ]) {
    const raw = await reset(invalid, [])
    assert.throws(loadBaseline, PolicyBaselineError)
    await assert.rejects(
      updateBaselineAndApply(addTag('tag:test', 'fixture@')),
      PolicyBaselineError,
    )
    assert.equal(await rawFile(), raw)
    assert.deepEqual(fixture.policyWrites, [])
  }
})

test('a queued editor cannot regrant access after the last router is revoked', async () => {
  const { setSubnetTagsAction } = await import('../app/[locale]/(dash)/subnets/actions.ts')
  await reset(base(), [node('1', [green], [route])])
  const entered = Promise.withResolvers()
  const release = Promise.withResolvers()
  fixture.onRouteWrite = async () => {
    entered.resolve()
    await release.promise
    return true
  }
  const removing = revoke('1', route)
  await entered.promise
  const editing = setSubnetTagsAction(route, [], [blue])
  release.resolve()
  assert.deepEqual(await removing, { ok: true })
  assert.deepEqual(await editing, { ok: false, error: 'routeNotApproved' })
  assert.deepEqual(fixture.policyWrites, [])
  assert.deepEqual(fixture.nodes.get('1').approvedRoutes, [])
})
