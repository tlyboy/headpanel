'use client'

import { useRef, useTransition, type ReactNode } from 'react'
import { useSearchParams } from 'next/navigation'
import { useTranslations } from 'next-intl'
import { RotateCcw, Search } from 'lucide-react'
import { usePathname, useRouter } from '@/i18n/navigation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@/components/ui/select'
import { noAutofill } from '@/lib/no-autofill'
import { useResetOnHide } from '@/lib/use-reset-on-hide'

export interface FilterSelect {
  /** URL parameter name */
  name: string
  /** Placeholder shown when nothing is selected */
  placeholder: string
  /** An empty string for value means "All" */
  options: { value: string; label: string }[]
}

// The single toolbar at the top of each list page: filters and actions on the left, column visibility on the right.
// Filter state lives in the URL, not in the component: pages render per request on the server, and filtering happens on the server,
// giving us shareable links and working back/forward navigation for free.
// If placeholder is omitted, the search area isn't rendered (those pages have nothing to filter),
// but the toolbar remains for action buttons and column filters — all six list pages look the same.
export function ListFilters({
  placeholder,
  selects = [],
  actions,
  columns,
}: {
  placeholder?: string
  selects?: FilterSelect[]
  /** Page-level action buttons, with Add first */
  actions?: ReactNode
  /** Column filter dropdown on the right */
  columns?: ReactNode
}) {
  const t = useTranslations('common')
  const router = useRouter()
  const pathname = usePathname()
  const params = useSearchParams()
  const [pending, start] = useTransition()
  const inputRef = useRef<HTMLInputElement>(null)
  // The input is uncontrolled: the URL is the single source of truth. The key changes with the URL's q,
  // so back/forward navigation remounts the component and defaultValue naturally returns to the right value.
  const urlQ = params.get('q') ?? ''
  const searchable = placeholder != null
  useResetOnHide(() => {
    // An unsubmitted draft would otherwise sit over a list that ignores it
    if (inputRef.current) inputRef.current.value = urlQ
  })

  function push(next: URLSearchParams) {
    // Any filter change should return to the first page; otherwise, you'll end up on a page number that no longer exists
    next.delete('page')
    const qs = next.toString()
    start(() => router.replace(qs ? `${pathname}?${qs}` : pathname))
  }

  function setParam(name: string, value: string) {
    const next = new URLSearchParams(params.toString())
    if (value) next.set(name, value)
    else next.delete(name)
    push(next)
  }

  function submitSearch() {
    const v = inputRef.current?.value.trim() ?? ''
    if (v !== urlQ) setParam('q', v)
  }

  return (
    <div className="flex items-start justify-between gap-2 max-sm:flex-wrap max-sm:items-center max-sm:[&_button]:min-h-10">
      <div className="flex flex-1 flex-wrap items-center gap-2 max-sm:contents">
        {searchable && (
          <>
            <form
              className="relative max-sm:w-full"
              onSubmit={(e) => {
                e.preventDefault()
                submitSearch()
              }}
            >
              <Search className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
              <Input
                key={urlQ}
                ref={inputRef}
                name="q"
                {...noAutofill}
                defaultValue={urlQ}
                // Filter on blur: the button just provides an explicit option, without affecting people who prefer Enter or simply click away
                onBlur={submitSearch}
                placeholder={placeholder}
                aria-label={placeholder}
                className="w-56 pl-8 max-sm:h-10 max-sm:w-full"
              />
            </form>

            {selects.map((s) => (
              <Select
                key={s.name}
                items={[
                  { value: '__all', label: s.placeholder },
                  ...s.options.map((o) => ({ value: o.value, label: o.label })),
                ]}
                // Pass null when unfiltered, not __all: the placeholder is shown only when no value is selected.
                // Don't pass undefined either; that makes Select uncontrolled, so it won't update when the URL changes
                value={params.get(s.name) ?? null}
                onValueChange={(v) => setParam(s.name, !v || v === '__all' ? '' : v)}
              >
                <SelectTrigger className="w-40">
                  <SelectValue placeholder={s.placeholder} />
                </SelectTrigger>
                <SelectContent>
                  <SelectItem value="__all">{s.placeholder}</SelectItem>
                  {s.options.map((o) => (
                    <SelectItem key={o.value} value={o.value}>
                      {o.label}
                    </SelectItem>
                  ))}
                </SelectContent>
              </Select>
            ))}

            <Button disabled={pending} onClick={submitSearch}>
              <Search className="max-sm:hidden" />
              {t('search')}
            </Button>
            {/* Always visible and clickable: making it appear and disappear would cause the buttons after it to jump left and right, while a disabled button
                still makes people wonder "Can I click this right now?" — with no filter, just click it to return to the default state */}
            <Button
              variant="outline"
              disabled={pending}
              onClick={() => start(() => router.replace(pathname))}
            >
              <RotateCcw />
              {t('reset')}
            </Button>
          </>
        )}

        {actions}
      </div>

      {columns && <div className="max-sm:ml-auto">{columns}</div>}
    </div>
  )
}
