import 'server-only'

// Shared across Next server chunks in one process.
const state: typeof globalThis & {
  headpanelWrites?: Partial<Record<'routes' | 'policy', Promise<void>>>
} = globalThis

export function serialize<T>(key: 'routes' | 'policy', run: () => Promise<T>): Promise<T> {
  const queues = (state.headpanelWrites ??= {})
  const result = (queues[key] ?? Promise.resolve()).then(run)
  queues[key] = result.then(
    () => undefined,
    () => undefined,
  )
  return result
}
