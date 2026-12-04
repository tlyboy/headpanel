import assert from 'node:assert/strict'
import { existsSync } from 'node:fs'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:http'
import { registerHooks } from 'node:module'
import { once } from 'node:events'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { test } from 'node:test'
import { fileURLToPath, pathToFileURL } from 'node:url'

test('invalid snapshots preserve node metadata, while an explicit empty list can remove it', async () => {
  const root = fileURLToPath(new URL('../', import.meta.url))
  const fixture = await mkdtemp(join(tmpdir(), 'headpanel-node-sync-'))
  const pending = []
  const api = createServer((request, response) => {
    assert.equal(request.url, '/api/v1/node')
    response.writeHead(200, { 'content-type': 'application/json' })
    response.end(JSON.stringify(pending.shift()))
  })
  const hooks = registerHooks({
    resolve(spec, context, next) {
      if (spec === 'server-only') {
        return { url: 'data:text/javascript,export%20%7B%7D', shortCircuit: true }
      }
      if (spec === 'next/server') {
        return {
          url: 'data:text/javascript,export%20function%20after()%20%7B%7D',
          shortCircuit: true,
        }
      }
      if (spec.startsWith('@/')) {
        const source = join(root, spec.slice(2))
        return next(
          pathToFileURL(existsSync(source + '.ts') ? source + '.ts' : join(source, 'index.ts'))
            .href,
          context,
        )
      }
      if (spec.startsWith('./')) {
        const source = new URL(spec + '.ts', context.parentURL)
        if (existsSync(source)) return next(source.href, context)
      }
      return next(spec, context)
    },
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
    hooks.deregister()
    sqlite?.close()
    if (api.listening) {
      const closed = once(api, 'close')
      api.close()
      await closed
    }
    await rm(fixture, { recursive: true, force: true })
  }
})
