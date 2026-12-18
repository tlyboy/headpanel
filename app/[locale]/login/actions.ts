'use server'

import { getLocale, getTranslations } from 'next-intl/server'
import { signIn } from '@/lib/auth'
import { auditAfter } from '@/lib/db'
import { redirect } from '@/i18n/navigation'

export interface LoginState {
  error?: string
}

export async function login(_prev: LoginState, formData: FormData): Promise<LoginState> {
  const [locale, t] = await Promise.all([getLocale(), getTranslations('auth')])
  const username = String(formData.get('username') ?? '').trim()
  const password = String(formData.get('password') ?? '')
  if (!username || !password) return { error: t('missing') }
  const result = await signIn(username, password, String(formData.get('code') ?? '').trim())
  if ('error' in result && result.error === 'limited') return { error: t('limited') }
  if ('error' in result) {
    auditAfter('login.fail', username.slice(0, 128))
    return { error: t('invalid') }
  }

  auditAfter('login.success', username, undefined, { actor: username })
  redirect({ href: '/dashboard', locale })
  return {}
}
