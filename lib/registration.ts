// A public registration host may differ from the panel's internal API host.
// Only extract the ID. Never visit a submitted URL or execute a command.
export function registrationId(input: unknown): string | null {
  if (typeof input !== 'string' || input.length > 2048) return null
  const text = input.trim()
  const id = /^hskey-authreq-[A-Za-z0-9_-]{24}$/
  if (id.test(text)) return text
  if (!/^https?:\/\//i.test(text) || /[\s\\?#]/.test(text)) return null
  try {
    const url = new URL(text)
    if (url.username || url.password) return null
    const value = url.pathname.match(/\/register\/([^/]+)\/?$/)?.[1]
    return value && id.test(value) ? value : null
  } catch {
    return null
  }
}
