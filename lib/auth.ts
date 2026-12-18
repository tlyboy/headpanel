import 'server-only'

import { createHash, randomUUID, randomBytes, scryptSync, timingSafeEqual } from 'node:crypto'
import { cache } from 'react'
import { cookies } from 'next/headers'
import { getLocale } from 'next-intl/server'
import { SignJWT, jwtVerify } from 'jose'
import { eq } from 'drizzle-orm'
import { redirect } from '@/i18n/navigation'
import { Secret, TOTP } from 'otpauth'
import { openKey, sealKey } from './key-vault'
import { db } from '@/lib/db'
import { admins } from '@/lib/db/schema'
import { requiredEnv } from '@/lib/env'

const COOKIE = 'hs_session'
const MAX_AGE = 60 * 60 * 24 * 7 // 7 days

function secret() {
  return new TextEncoder().encode(requiredEnv('SESSION_SECRET'))
}

export interface Session {
  sub: string
  id: string
}

// ---- Password hashing (node:crypto scrypt, built-in, no dependency) ----
// Storage format: "<saltHex>:<hashHex>"
export function hashPassword(password: string): string {
  const salt = randomBytes(16)
  const hash = scryptSync(password, salt, 32)
  return `${salt.toString('hex')}:${hash.toString('hex')}`
}

export function verifyPassword(password: string, stored: string): boolean {
  const [saltHex, hashHex] = stored.split(':')
  if (!saltHex || !hashHex) return false
  const salt = Buffer.from(saltHex, 'hex')
  const expected = Buffer.from(hashHex, 'hex')
  const actual = scryptSync(password, salt, expected.length)
  return expected.length === actual.length && timingSafeEqual(expected, actual)
}

// First bootstraps an admin account from explicit environment variables.
export function ensureSeedAdmin() {
  const count = db.select().from(admins).all().length
  if (count > 0) return
  const username = requiredEnv('ADMIN_USERNAME')
  const pw = requiredEnv('ADMIN_PASSWORD')
  db.insert(admins)
    .values({
      username,
      passwordHash: hashPassword(pw),
    })
    .run()
}

const idle = 30 * 60_000
const digest = (value: string) => createHash('sha256').update(value).digest('hex')

function factor(user: string) {
  return db.$client.prepare('SELECT * FROM panel_factors WHERE username=?').get(user) as
    | { secret: string | null; counter: number; recovery: string }
    | undefined
}

export function hasFactor(user: string) {
  return Boolean(factor(user)?.secret)
}

function authenticator(user: string, sealed: string) {
  return new TOTP({
    issuer: 'Headpanel',
    label: user,
    secret: Secret.fromBase32(openKey('totp:' + user, sealed)),
  })
}

function counter(user: string, sealed: string, code: string) {
  if (!/^\d{6}$/.test(code)) return null
  const timestamp = Date.now()
  const delta = authenticator(user, sealed).validate({ token: code, timestamp, window: 1 })
  return delta === null ? null : Math.floor(timestamp / 30000) + delta
}

function verifyFactor(user: string, code: string) {
  const row = factor(user)
  if (!row?.secret) return true
  const tick = counter(user, row.secret, code)
  if (tick !== null && tick > row.counter) {
    db.$client.prepare('UPDATE panel_factors SET counter=? WHERE username=?').run(tick, user)
    return true
  }
  const hashes: string[] = JSON.parse(row.recovery)
  const index = hashes.indexOf(digest(code.toLowerCase()))
  if (index < 0) return false
  hashes.splice(index, 1)
  db.$client
    .prepare('UPDATE panel_factors SET recovery=? WHERE username=?')
    .run(JSON.stringify(hashes), user)
  return true
}

type Failure = { error: 'limited' | 'invalid' }
function attempt<T extends object>(user: string, check: (hash: string) => T | null): T | Failure {
  const sql = db.$client
  return sql
    .transaction((): T | Failure => {
      const account = db.select().from(admins).where(eq(admins.username, user)).get()
      const bucket = account ? 'admin:' + user : 'unknown'
      const now = Date.now()
      const limit = sql
        .prepare('SELECT failures FROM login_limits WHERE bucket=? AND until_ms>?')
        .get(bucket, now) as { failures: number } | undefined
      if (limit && limit.failures >= 8) return { error: 'limited' }
      const result = account && check(account.passwordHash)
      if (!result) {
        if (limit)
          sql.prepare('UPDATE login_limits SET failures=failures+1 WHERE bucket=?').run(bucket)
        else
          sql
            .prepare('INSERT OR REPLACE INTO login_limits VALUES (?,1,?)')
            .run(bucket, now + 300000)
        return { error: 'invalid' }
      }
      sql.prepare('DELETE FROM login_limits WHERE bucket=?').run(bucket)
      return result
    })
    .immediate()
}

export async function signIn(user: string, password: string, code: string) {
  ensureSeedAdmin()
  const jar = await cookies()
  const now = Date.now()
  const exp = Math.floor(now / 1000) + MAX_AGE
  const token = await new SignJWT({})
    .setProtectedHeader({ alg: 'HS256' })
    .setSubject(user)
    .setJti(randomUUID())
    .setIssuedAt()
    .setExpirationTime(exp)
    .sign(secret())
  const result = attempt(user, (hash) => {
    if (!verifyPassword(password, hash) || !verifyFactor(user, code)) return null
    db.$client.prepare('DELETE FROM panel_sessions WHERE expires<=?').run(now)
    db.$client
      .prepare('INSERT INTO panel_sessions(id,username,expires,seen) VALUES(?,?,?,?)')
      .run(digest(token), user, exp * 1000, now)
    return { ok: true }
  })
  if ('error' in result) return result
  jar.set(COOKIE, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: process.env.NODE_ENV === 'production',
    path: '/',
    maxAge: MAX_AGE,
  })
  return result
}

export async function destroySession() {
  const jar = await cookies()
  const token = jar.get(COOKIE)?.value
  if (token)
    db.$client
      .prepare('UPDATE panel_sessions SET revoked=1,pending=NULL WHERE id=?')
      .run(digest(token))
  jar.delete(COOKIE)
}

function active({ id, sub }: Session) {
  const now = Date.now()
  return db.$client
    .prepare(`SELECT pending,deadline FROM panel_sessions JOIN admins ON admins.username=panel_sessions.username
  WHERE panel_sessions.id=? AND panel_sessions.username=? AND revoked=0 AND expires>? AND seen>?`)
    .get(id, sub, now, now - idle) as { pending: string | null; deadline: number } | undefined
}

export function touchSession(s: Session) {
  const now = Date.now()
  return (
    db.$client
      .prepare(
        'UPDATE panel_sessions SET seen=? WHERE id=? AND username=? AND revoked=0 AND expires>? AND seen>?',
      )
      .run(now, s.id, s.sub, now, now - idle).changes > 0
  )
}

export const getSession = cache(async function getSession(): Promise<Session | null> {
  const token = (await cookies()).get(COOKIE)?.value
  if (!token) return null
  const { payload } = await jwtVerify(token, secret(), { algorithms: ['HS256'] }).catch(() => ({
    payload: null,
  }))
  if (!payload?.sub || !payload.exp || !payload.iat) return null
  const s = { sub: payload.sub, id: digest(token) }
  // A row in panel_factors also fences off unregistered pre-upgrade cookies after revocation.
  if (payload.jti === undefined && payload.iat * 1000 > Date.now() - idle) {
    db.$client
      .prepare(`INSERT OR IGNORE INTO panel_sessions(id,username,expires,seen)
    SELECT ?,?,?,? WHERE NOT EXISTS (SELECT 1 FROM panel_factors WHERE username=?)`)
      .run(s.id, s.sub, payload.exp * 1000, payload.iat * 1000, s.sub)
  }
  return active(s) ? s : null
})

function revokeOthers({ sub, id }: Session) {
  db.$client.prepare('INSERT OR IGNORE INTO panel_factors(username) VALUES(?)').run(sub)
  db.$client
    .prepare('UPDATE panel_sessions SET revoked=1,pending=NULL WHERE username=? AND id<>?')
    .run(sub, id)
}

export type SecurityAction = 'begin' | 'confirm' | 'disable' | 'revoke'
export function changeSecurity(s: Session, action: SecurityAction, password: string, code: string) {
  const { sub, id } = s
  const sql = db.$client
  return attempt<{ uri?: string; codes?: string[] }>(sub, (hash) => {
    const current = active(s)
    if (!current) return null
    if (action === 'confirm') {
      if (hasFactor(sub) || !current.pending || current.deadline <= Date.now()) return null
      const tick = counter(sub, current.pending, code)
      if (tick === null) return null
      const codes = Array.from({ length: 8 }, () => randomBytes(10).toString('hex'))
      sql
        .prepare(
          'INSERT OR REPLACE INTO panel_factors(username,secret,counter,recovery) VALUES(?,?,?,?)',
        )
        .run(sub, current.pending, tick, JSON.stringify(codes.map(digest)))
      sql.prepare('UPDATE panel_sessions SET pending=NULL WHERE id=?').run(id)
      revokeOthers(s)
      return { codes }
    }
    if (!verifyPassword(password, hash)) return null
    if (action === 'begin' && !hasFactor(sub)) {
      const sealed = sealKey('totp:' + sub, new Secret({ size: 20 }).base32)
      sql
        .prepare('UPDATE panel_sessions SET pending=?,deadline=? WHERE id=?')
        .run(sealed, Date.now() + 600000, id)
      return { uri: authenticator(sub, sealed).toString() }
    }
    if (action === 'disable' && hasFactor(sub) && verifyFactor(sub, code)) {
      sql
        .prepare('UPDATE panel_factors SET secret=NULL,counter=NULL,recovery=NULL WHERE username=?')
        .run(sub)
    } else if (action !== 'revoke') return null
    revokeOthers(s)
    return {}
  })
}

export async function requireSession(): Promise<Session> {
  const s = await getSession()
  if (!s) {
    const locale = await getLocale()
    redirect({ href: '/login', locale })
    throw new Error('Redirect failed')
  }
  return s
}
