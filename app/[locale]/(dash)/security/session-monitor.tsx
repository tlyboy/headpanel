'use client'

import { useEffect } from 'react'
import { sessionAlive } from './actions'

export function SessionMonitor() {
  useEffect(() => {
    let last = 0
    let pending = false
    async function check(event?: Event) {
      const activity = event?.isTrusted && event.type !== 'visibilitychange'
      if (document.hidden || pending || (activity && Date.now() - last < 30000)) return
      pending = true
      try {
        if (!(await sessionAlive(Boolean(activity)))) window.location.reload()
        else if (activity) last = Date.now()
      } catch {
        // A temporary network outage should not discard unsaved input.
      } finally {
        pending = false
      }
    }
    const events = ['pointerdown', 'keydown', 'wheel', 'touchmove', 'visibilitychange']
    for (const name of events) document.addEventListener(name, check, { passive: true })
    const timer = setInterval(check, 60000)
    return () => {
      clearInterval(timer)
      for (const name of events) document.removeEventListener(name, check)
    }
  }, [])
  return null
}
