import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto'
import { readFileSync, writeFileSync } from 'node:fs'
import type Database from 'better-sqlite3'

const prefix = 'hp:v1:'
function secret() {
  const db = process.env.DATABASE_URL?.replace(/^file:/, '')
  const path = process.env.HEADPANEL_KEY_FILE || (db && db + '.vault')
  if (!path) throw new Error('Missing installation key path')
  if (!process.env.HEADPANEL_KEY_FILE) {
    try {
      writeFileSync(/* turbopackIgnore: true */ path, randomBytes(32), { flag: 'wx', mode: 0o600 })
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e
    }
  }
  const key = readFileSync(/* turbopackIgnore: true */ path)
  if (key.length !== 32) throw new Error('Expected a 32-byte Headpanel key')
  return key
}

export function sealKey(id: string, plain: string) {
  const nonce = randomBytes(12)
  const cipher = createCipheriv('aes-256-gcm', secret(), nonce)
  cipher.setAAD(Buffer.from(id))
  return (
    prefix +
    Buffer.concat([
      nonce,
      cipher.update(plain, 'utf8'),
      cipher.final(),
      cipher.getAuthTag(),
    ]).toString('base64')
  )
}

export function openKey(id: string, value: string) {
  if (!value.startsWith(prefix)) throw new Error('Invalid installation key record')
  const bytes = Buffer.from(value.slice(prefix.length), 'base64')
  const cipher = createDecipheriv('aes-256-gcm', secret(), bytes.subarray(0, 12))
  cipher.setAAD(Buffer.from(id))
  cipher.setAuthTag(bytes.subarray(-16))
  return Buffer.concat([cipher.update(bytes.subarray(12, -16)), cipher.final()]).toString('utf8')
}

export function migrateKeys(sqlite: Database.Database) {
  sqlite.pragma('secure_delete = ON')
  const changed = sqlite
    .transaction(() => {
      const rows = sqlite.prepare('SELECT headscale_id AS id, key FROM preauth_keys').all() as {
        id: string
        key: string
      }[]
      const write = sqlite.prepare('UPDATE preauth_keys SET key=? WHERE headscale_id=?')
      let count = 0
      for (const { id, key } of rows) {
        if (key.startsWith(prefix)) {
          openKey(id, key)
          continue
        }
        const encoded = sealKey(id, key)
        if (openKey(id, encoded) !== key) throw new Error('Key migration verification failed')
        write.run(encoded, id)
        count++
      }
      return count
    })
    .immediate()
  if (changed) sqlite.pragma('wal_checkpoint(TRUNCATE)')
  return changed
}
