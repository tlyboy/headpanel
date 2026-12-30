'use client'

import { useState, useTransition } from 'react'
import { Link2 } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { noAutofill } from '@/lib/no-autofill'
import { useResetOnHide } from '@/lib/use-reset-on-hide'
import { registerNodeAction } from './actions'

export function RegisterNode({ user }: { user: string }) {
  const t = useTranslations('registration')
  const common = useTranslations('common')
  const [open, setOpen] = useState(false)
  const [busy, start] = useTransition()
  const [input, setInput] = useState('')
  const [error, setError] = useState('')

  function close() {
    setOpen(false)
    setInput('')
    setError('')
  }
  useResetOnHide(close)

  function submit() {
    if (busy || !input.trim()) return
    setError('')
    start(async () => {
      try {
        const result = await registerNodeAction(input)
        if (!result.ok) return setError(result.error)
        close()
        toast.success(t('success', { name: result.name, ip: result.ip }))
      } catch {
        setError(t('failed'))
      }
    })
  }

  return (
    <>
      <Button onClick={() => setOpen(true)}>
        <Link2 />
        {t('title')}
      </Button>
      <Dialog
        open={open}
        onOpenChange={(next) => {
          if (!next && !busy) close()
        }}
      >
        <DialogContent showCloseButton={!busy}>
          <DialogHeader>
            <DialogTitle>{t('title')}</DialogTitle>
            <DialogDescription>{t('description', { user })}</DialogDescription>
          </DialogHeader>
          <div className="grid gap-2">
            <Label htmlFor="registration-id">{t('label')}</Label>
            <Input
              id="registration-id"
              {...noAutofill}
              spellCheck={false}
              autoCapitalize="none"
              placeholder="https://…/register/hskey-authreq-…"
              value={input}
              disabled={busy}
              onChange={(event) => {
                setInput(event.target.value)
                setError('')
              }}
              aria-invalid={!!error}
            />
            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </div>
          <DialogFooter>
            <Button variant="outline" onClick={close} disabled={busy}>
              {common('cancel')}
            </Button>
            <Button onClick={submit} disabled={busy || !input.trim()}>
              {busy ? common('processing') : t('submit')}
            </Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </>
  )
}
