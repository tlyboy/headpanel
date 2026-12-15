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
  const title = t('editTags', { route })
  function save() {
    start(async () => {
      const result = await setSubnetTagsAction(route, selected, picked)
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
      <DialogTrigger render={<Button variant="outline" size="sm" aria-label={title} />}>
        <span className="max-w-48 truncate">
          {selected.map(tagLabel).join(', ') || t('noTags')}
        </span>
        <Pencil />
      </DialogTrigger>
      <DialogContent>
        <DialogHeader>
          <DialogTitle>{title}</DialogTitle>
          <DialogDescription>{t('tagHint')}</DialogDescription>
        </DialogHeader>
        <fieldset disabled={pending} className="max-h-64 overflow-y-auto p-1">
          <TagChecklist options={options} picked={picked} onChange={setPicked} />
        </fieldset>
        {!picked.length && <p className="text-sm text-muted-foreground">{t('emptyTags')}</p>}
        <DialogFooter>
          <Button variant="outline" disabled={pending} onClick={() => setOpen(false)}>
            {common('cancel')}
          </Button>
          <Button disabled={pending || !options.length} onClick={save}>
            {pending ? t('working') : common('save')}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
