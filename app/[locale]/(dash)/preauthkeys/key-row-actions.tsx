'use client'

import { useState, useTransition } from 'react'
import { useRouter } from 'next/navigation'
import { MoreHorizontal } from 'lucide-react'
import { useTranslations } from 'next-intl'
import { toast } from 'sonner'
import { Button } from '@/components/ui/button'
import { psDownloadAndRun } from '@/lib/ps-command'
import { CmdBlock } from '@/components/cmd-block'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { useCurrentOrigin } from '@/lib/use-current-origin'
import { useResetOnHide } from '@/lib/use-reset-on-hide'
import { deleteKeyAction, revealKeyAction } from './actions'

export function KeyRowActions({
  id,
  modeLabel,
  headscaleUrl,
  panelBasePath,
}: {
  id: string
  modeLabel: string
  headscaleUrl: string
  panelBasePath: string
}) {
  const t = useTranslations('keyActions')
  const common = useTranslations('common')
  const router = useRouter()
  const [pending, start] = useTransition()
  const [plaintext, setPlaintext] = useState<string | null>(null)
  const [cmdOpen, setCmdOpen] = useState(false)
  function closeCommands() {
    setCmdOpen(false)
    setPlaintext(null)
  }
  const [delOpen, setDelOpen] = useState(false)
  useResetOnHide(() => {
    closeCommands()
    setDelOpen(false)
  })
  const panel = `${useCurrentOrigin()}${panelBasePath}`

  function del() {
    start(async () => {
      const r = await deleteKeyAction(id)
      if (r.ok) {
        toast.success(t('deleted'))
        setDelOpen(false)
        router.refresh()
      } else {
        toast.error(r.error ?? common('deleteFailed'))
      }
    })
  }

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger render={<Button variant="ghost" size="icon" className="size-8" />}>
          <MoreHorizontal className="size-4" />
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem
            disabled={pending}
            onClick={() =>
              start(async () => {
                try {
                  setPlaintext(await revealKeyAction(id))
                  setCmdOpen(true)
                } catch {
                  toast.error(common('operationFailed'))
                }
              })
            }
          >
            {t('installCommands')}
          </DropdownMenuItem>
          <DropdownMenuItem variant="destructive" onClick={() => setDelOpen(true)}>
            {t('deleteKey')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      <Dialog
        open={cmdOpen}
        onOpenChange={(open) => {
          if (!open) closeCommands()
        }}
      >
        <DialogContent className="sm:max-w-2xl">
          <DialogHeader>
            <DialogTitle>{t('commandsTitle', { mode: modeLabel })}</DialogTitle>
            <DialogDescription>{t('commandsDescription')}</DialogDescription>
          </DialogHeader>
          {plaintext ? (
            <div className="flex flex-col gap-3">
              <CmdBlock label="PreAuthKey" cmd={plaintext} />
              <CmdBlock
                label={t('linuxInstall')}
                cmd={`curl -fsSL ${panel}/api/scripts/install-tailscale.sh -o /tmp/ts-install.sh && sudo env HEADSCALE_URL="${headscaleUrl}" bash /tmp/ts-install.sh ${plaintext}`}
              />
              <CmdBlock
                label={t('macInstall')}
                cmd={`P=$(curl -fsSL https://pkgs.tailscale.com/stable/ | grep -oE 'Tailscale-[0-9.]+-macos\\.pkg' | head -1) && rm -f /tmp/ts.pkg; for i in 1 2 3 4 5 6 7 8 9 10; do curl -fsSL -C - --speed-limit 102400 --speed-time 10 "https://pkgs.tailscale.com/stable/$P" -o /tmp/ts.pkg && break; sleep 2; done; sudo installer -pkg /tmp/ts.pkg -target / && sudo ln -sf "/Applications/Tailscale.app/Contents/MacOS/Tailscale" /usr/local/bin/tailscale && sudo tailscale up --login-server=${headscaleUrl} --authkey=${plaintext}`}
              />
              <CmdBlock
                label={t('windowsInstall')}
                cmd={psDownloadAndRun(
                  `${panel}/api/scripts/install-tailscale.ps1`,
                  'ts.ps1',
                  `-AuthKey "${plaintext}" -HeadscaleUrl "${headscaleUrl}"`,
                )}
              />
              <CmdBlock
                label={t('directUp')}
                cmd={`sudo tailscale up --login-server=${headscaleUrl} --authkey=${plaintext}`}
              />
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t('missingPlaintext')}</p>
          )}
        </DialogContent>
      </Dialog>

      <AlertDialog open={delOpen} onOpenChange={setDelOpen}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t('deleteTitle', { id })}</AlertDialogTitle>
            <AlertDialogDescription>{t('deleteDescription')}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel disabled={pending}>{common('cancel')}</AlertDialogCancel>
            <AlertDialogAction
              disabled={pending}
              onClick={(e) => {
                e.preventDefault()
                del()
              }}
            >
              {pending ? t('deleting') : t('confirmDelete')}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  )
}
