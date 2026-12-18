import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test, vi } from 'vitest'

vi.mock('server-only', () => ({}))
vi.mock('next/server', () => ({ after: () => {} }))

test('invalid snapshots preserve node metadata, while an explicit empty list can remove it', async () => {
  const fixture = await mkdtemp(join(tmpdir(), 'headpanel-node-sync-'))
  const pending = []
  const api = createServer((request, response) => {
    assert.equal(request.url, '/api/v1/node')
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(pending.shift()))
  })
  let sqlite
  try {
    api.listen(0, '127.0.0.1')
    await once(api, 'listening')
    process.env.HEADSCALE_API_URL = `http://127.0.0.1:${api.address().port}`
    process.env.HEADSCALE_API_KEY = 'fixture'
    process.env.DATABASE_URL = join(fixture, 'panel.sqlite')
    const { setNodeNote, syncAndListNodes } = await import('../lib/nodes-sync.ts')
    const { getDb } = await import('../lib/db/index.ts')
    sqlite = getDb().$client
    const node = { id: '7', givenName: 'fixture', tags: ['tag:fixture'] }
    pending.push({ nodes: [node] })
    await syncAndListNodes()
    setNodeNote(node.id, 'preserve my note')
    const readNote = sqlite.prepare('SELECT note FROM node_meta WHERE headscale_id = ?')

    const unrelated = { id: '8', tags: [] }
    const invalidTags = { id: '8', tags: [null] }
    for (const payload of [
      {},
      null,
      { nodes: null },
      { nodes: [unrelated, {}] },
      { nodes: [invalidTags] },
      { nodes: [unrelated, unrelated] },
    ]) {
      pending.push(payload)
      const result = await syncAndListNodes().catch((error) => error)
      assert.equal(
        readNote.get(node.id)?.note,
        'preserve my note',
        'invalid response must not erase a node note',
      )
      assert.match(result.message, /invalid node list snapshot/)
    }

    pending.push({ nodes: [node, { id: '9' }] })
    const [unchanged, untagged] = await syncAndListNodes()
    assert.equal(unchanged.note, 'preserve my note')
    assert.equal(untagged.status, 'pending')
    assert.deepEqual(untagged.tags, [])

    pending.push({ nodes: [] })
    assert.deepEqual(await syncAndListNodes(), [])
    assert.equal(readNote.get(node.id), undefined)
  } finally {
    sqlite?.close()
    if (api.listening) {
      const closed = once(api, 'close')
      api.close()
      await closed
    }
    await rm(fixture, { recursive: true, force: true })
  }
})

test('key migration preserves installation commands and authenticates each record', async () => {
  const { migrateKeys, sealKey, openKey } = await import('../lib/key-vault.ts')
  const { default: Database } = await import('better-sqlite3')
  const { writeFile, readFile } = await import('node:fs/promises')
  const dir = await mkdtemp(join(tmpdir(), 'vault-'))
  const file = join(dir, 'panel.db')
  const db = new Database(file)
  const path = join(dir, 'secret')
  vi.stubEnv('HEADPANEL_KEY_FILE', path)
  try {
    await writeFile(path, Buffer.alloc(32, 1))
    db.pragma('journal_mode = WAL')
    db.exec(
      "CREATE TABLE preauth_keys(headscale_id TEXT PRIMARY KEY,key TEXT); INSERT INTO preauth_keys VALUES ('42','fixture-private-key')",
    )
    assert.equal(migrateKeys(db), 1)
    const value = db.prepare('SELECT key FROM preauth_keys').get().key
    assert.equal(openKey('42', value), 'fixture-private-key')
    assert.notEqual(value, sealKey('42', 'fixture-private-key'))
    assert.throws(() => openKey('43', value))
    assert.equal(migrateKeys(db), 0)
    assert(!(await readFile(file)).includes('fixture-private-key'))
    await writeFile(path, Buffer.alloc(32, 2))
    assert.throws(() => migrateKeys(db))
    assert.equal(db.prepare('SELECT key FROM preauth_keys').get().key, value)
  } finally {
    vi.unstubAllEnvs()
    db.close()
    await rm(dir, { recursive: true, force: true })
  }
})
