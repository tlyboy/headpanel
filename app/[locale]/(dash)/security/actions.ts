'use server'

import QRCode from 'qrcode'
import {
  changeSecurity,
  requireSession,
  getSession,
  touchSession,
  type SecurityAction,
} from '@/lib/auth'
import { auditAfter } from '@/lib/db'

export async function sessionAlive(activity: boolean) {
  const session = await getSession()
  return Boolean(session && (!activity || touchSession(session)))
}

export async function updateSecurity(action: SecurityAction, data: FormData) {
  const session = await requireSession()
  const result = changeSecurity(
    session,
    action,
    String(data.get('password') ?? ''),
    String(data.get('code') ?? '').trim(),
  )
  if ('error' in result) {
    if (result.error === 'invalid')
      auditAfter('security.fail', session.sub, undefined, { actor: session.sub })
    return result
  }
  auditAfter('security.' + action, session.sub, undefined, { actor: session.sub })
  return {
    qr: result.uri ? await QRCode.toDataURL(result.uri, { width: 256 }) : undefined,
    codes: result.codes,
  }
}
