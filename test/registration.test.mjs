import { afterEach, beforeEach, expect, test, vi } from 'vitest'
import { registrationId } from '../lib/registration.ts'
import { registerNodeAction } from '../app/[locale]/(dash)/nodes/actions.ts'
import { auditAfter } from '@/lib/db'
import { requireSession } from '@/lib/auth'

vi.mock('server-only', () => ({}))
vi.mock('next/cache', () => ({ revalidatePath: vi.fn() }))
vi.mock('next-intl/server', () => ({ getTranslations: async () => (key) => key }))
vi.mock('@/lib/auth', () => ({ requireSession: vi.fn(async () => ({ sub: 'operator' })) }))
vi.mock('@/lib/db', () => ({ auditAfter: vi.fn() }))
vi.mock('@/lib/nodes-sync', () => ({}))
vi.mock('@/lib/policy', () => ({}))

const id = 'hskey-authreq-' + 'Az_0-b'.repeat(4)
const url = 'https://public.example/register/' + id

beforeEach(() => {
  vi.stubEnv('HEADSCALE_API_URL', 'https://internal.example/api/v1')
  vi.stubEnv('HEADSCALE_API_KEY', 'test-key')
  vi.stubEnv('HEADPANEL_DEFAULT_HS_USER', 'test-user')
  vi.stubGlobal('fetch', vi.fn())
})
afterEach(() => {
  vi.clearAllMocks()
  vi.unstubAllGlobals()
  vi.unstubAllEnvs()
})

test('accepts auth IDs and registration paths, never shell commands or other keys', async () => {
  expect(registrationId(' ' + id + ' ')).toBe(id)
  expect(registrationId(url + '/')).toBe(id)
  for (const bad of [
    null,
    '',
    id.slice(0, -1),
    id + 'x',
    'hskey-auth-' + id,
    'file:///register/' + id,
    url + '?x=1',
    url + '/other',
    'headscale auth register --auth-id ' + id,
  ]) {
    expect(await registerNodeAction(bad)).toEqual({ ok: false, error: 'invalid' })
  }
  expect(fetch).not.toHaveBeenCalled()
})

test('requires login before registration', async () => {
  requireSession.mockRejectedValueOnce(new Error('login'))
  await expect(registerNodeAction(id)).rejects.toThrow('login')
  expect(fetch).not.toHaveBeenCalled()
})

test('uses the configured API and default user, auditing only device and actor details', async () => {
  fetch.mockResolvedValueOnce(
    Response.json({
      node: { id: '9', givenName: 'device', ipAddresses: ['fd00::1', '100.64.0.9'] },
    }),
  )
  expect(await registerNodeAction(url)).toEqual({ ok: true, name: 'device', ip: '100.64.0.9' })
  expect(fetch).toHaveBeenCalledTimes(1)
  expect(fetch).toHaveBeenCalledWith(
    'https://internal.example/api/v1/auth/register',
    expect.objectContaining({
      method: 'POST',
      body: JSON.stringify({ authId: id, user: 'test-user' }),
      redirect: 'error',
    }),
  )
  expect(auditAfter).toHaveBeenCalledWith('node.register', 'device (#9)', 'test-user', {
    actor: 'operator',
  })
})

test.each([
  [404, 'missing'],
  [500, 'failed'],
])('redacts echoed IDs on HTTP %i', async (status, error) => {
  fetch.mockResolvedValueOnce(new Response('error: ' + id, { status }))
  expect(await registerNodeAction(id)).toEqual({ ok: false, error })
  expect(auditAfter).not.toHaveBeenCalled()
})
