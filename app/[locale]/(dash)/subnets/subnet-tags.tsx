'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { Pencil } from 'lucide-react'
import { toast } from 'sonner'
import { TagChecklist } from '@/components/tag-checklist'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogDescription,
  DialogFooter,
  DialogTrigger,
} from '@/components/ui/dialog'
import { tagLabel } from '@/lib/format'
import { useResetOnHide } from '@/lib/use-reset-on-hide'
import { setSubnetTagsAction } from './actions'

export function SubnetTags({
  route,
  options,
  selected,
}: {
  route: string
  options: string[]
  selected: string[]
}) {
  const t = useTranslations('subnets')
  const common = useTranslations('common')
  const router = useRouter()
  const [open, setOpen] = useState(false)
  const [picked, setPicked] = useState(selected)
  const [pending, start] = useTransition()
  useResetOnHide(() => setOpen(false))
  const added = picked.filter((tag) => !selected.includes(tag))
  const removed = selected.filter((tag) => !picked.includes(tag))
  const title = t('editTags', { route })
  function save() {
    start(async () => {
      const result = await setSubnetTagsAction(route, selected, picked).catch(() => ({
        ok: false,
        error: t('unconfirmed'),
      }))
      if (!result.ok) {
        toast.error(result.error ?? common('operationFailed'))
        router.refresh()
        return
      }
      toast.success(t('tagsSaved'))
      setOpen(false)
      router.refresh()
    })
  }
  return (
    <Dialog
      open={open}
      onOpenChange={(value) => {
        if (pending) return
        if (value) setPicked(selected)
        setOpen(value)
      }}
    >
      <DialogTrigger
        render={
          <Button
            variant="outline"
            size="sm"
            className="max-w-full max-sm:h-10"
            aria-label={title}
            title={selected.map(tagLabel).join(', ') || title}
          />
        }
      >
        <span className="max-w-48 truncate">
          {selected.map(tagLabel).join(', ') || t('noTags')}
        </span>
        <Pencil />
      </DialogTrigger>
      <DialogContent className="max-h-[90svh] overflow-y-auto [&_label]:break-all [&_label]:whitespace-normal">
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('tagHint')}</DialogDescription>
        </DialogHeader>
        {!options.length && <p className="text-sm">{t('noRules')}</p>}
        <fieldset
          aria-busy={pending}
          disabled={pending}
          className="max-h-64 overflow-y-auto p-1 [&_label]:min-h-10 [&_label]:rounded-md [&_label]:px-3 [&_label]:hover:bg-muted [&_label:has([data-checked])]:bg-primary/10"
        >
          <TagChecklist options={options} picked={picked} onChange={setPicked} />
        </fieldset>
        <div role="status" className="space-y-1 text-sm break-words empty:hidden">
          {added.length > 0 && <p>{t('adding', { tags: added.map(tagLabel).join(', ') })}</p>}
          {removed.length > 0 && (
            <p className="text-destructive">
              {t('removing', { tags: removed.map(tagLabel).join(', ') })}
            </p>
          )}
        </div>
        {removed.length > 0 && !picked.length && (
          <p className="text-sm text-muted-foreground">{t('emptyTags')}</p>
        )}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => setOpen(false)}>
            {common('cancel')}
          </Button>
          <Button disabled={pending || (!added.length && !removed.length)} onClick={save}>
            {pending ? t('working') : common('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
