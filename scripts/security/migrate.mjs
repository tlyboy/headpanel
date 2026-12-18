import Database from 'better-sqlite3'
import { migrateKeys } from '../../lib/key-vault.ts'

const db = new Database(process.env.DATABASE_URL.replace(/^file:/, ''), { fileMustExist: true })
try {
  if (db.prepare("SELECT 1 FROM sqlite_master WHERE type='table' AND name='preauth_keys'").get()) {
    console.log('Encrypted installation keys:', migrateKeys(db))
  }
} finally {
  db.close()
}
