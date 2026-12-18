'use client'

import { useState, useTransition } from 'react'
import Image from 'next/image'
import { useTranslations } from 'next-intl'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Card, CardHeader, CardTitle, CardContent, CardDescription } from '@/components/ui/card'
import { updateSecurity } from './actions'

export function SecurityForm({ initial }: { initial: boolean }) {
  const t = useTranslations('security')
  const auth = useTranslations('auth')
  const [enabled, setEnabled] = useState(initial)
  const [qr, setQr] = useState<string>()
  const [codes, setCodes] = useState<string[]>()
  const [notice, setNotice] = useState('')
  const [busy, start] = useTransition()
  const mode = qr ? 'confirm' : enabled ? 'disable' : 'begin'
  function submit(action: typeof mode | 'revoke', data: FormData) {
    setNotice('')
    start(async () => {
      const result = await updateSecurity(action, data)
      if ('error' in result) {
        setNotice(auth(result.error))
        return
      }
      setNotice(
        t(
          action === 'revoke'
            ? 'revoked'
            : action === 'begin'
              ? 'scan'
              : action === 'confirm'
                ? 'saved'
                : 'disabled',
        ),
      )
      if (action === 'revoke') return
      setQr(result.qr)
      setCodes(result.codes)
      setEnabled(action === 'confirm')
    })
  }
  return (
    <div className="grid max-w-xl gap-4">
      <Card>
        <CardHeader>
          <CardTitle>{t('title')}</CardTitle>
          <CardDescription>{t(enabled ? 'on' : 'off')}</CardDescription>
        </CardHeader>
        <CardContent className="grid gap-4">
          {qr && (
            <Image
              src={qr}
              alt={t('scan')}
              width={256}
              height={256}
              unoptimized
              className="max-w-full"
            />
          )}
          {codes && (
            <div className="grid gap-2">
              <strong>{t('backup')}</strong>
              <div className="grid gap-1 sm:grid-cols-2">
                {codes.map((c) => (
                  <code className="break-all" key={c}>
                    {c}
                  </code>
                ))}
              </div>
              <Button onClick={() => setCodes(undefined)}>{t('hide')}</Button>
            </div>
          )}
          <form key={mode} className="grid gap-3" action={(data) => submit(mode, data)}>
            {!qr && (
              <label>
                {auth('password')}
                <Input required name="password" type="password" autoComplete="current-password" />
              </label>
            )}
            {(enabled || qr) && (
              <label>
                {t(qr ? 'otp' : 'code')}
                <Input name="code" required autoComplete="one-time-code" />
              </label>
            )}
            <Button type="submit" disabled={busy} variant={enabled ? 'destructive' : 'default'}>
              {t(mode)}
            </Button>
            {qr && (
              <Button
                type="button"
                variant="outline"
                disabled={busy}
                onClick={() => {
                  setQr(undefined)
                  setNotice('')
                }}
              >
                {t('restart')}
              </Button>
            )}
          </form>
        </CardContent>
      </Card>
      <div role="status" className="empty:hidden">
        {notice}
      </div>
      <Card>
        <CardHeader>
          <CardTitle>{t('sessions')}</CardTitle>
          <CardDescription>{t('idle')}</CardDescription>
        </CardHeader>
        <CardContent>
          <form className="grid gap-3" action={(data) => submit('revoke', data)}>
            <label>
              {auth('password')}
              <Input required name="password" type="password" autoComplete="current-password" />
            </label>
            <Button type="submit" variant="outline" disabled={busy}>
              {t('revoke')}
            </Button>
          </form>
        </CardContent>
      </Card>
    </div>
  )
}
