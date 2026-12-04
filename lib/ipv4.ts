export function parseIpv4(ip: string): number | null {
  const parts = ip.split('.')
  if (parts.length !== 4) return null
  let n = 0
  for (const p of parts) {
    if (!/^\d{1,3}$/.test(p)) return null
    const v = Number(p)
    if (v > 255) return null
    n = (n << 8) | v
  }
  return n >>> 0
}

function prefixMask(length: number): number {
  return length === 0 ? 0 : 0xffffffff << (32 - length)
}

function parseCidr(cidr: string) {
  const match = /^(\d{1,3}(?:\.\d{1,3}){3})\/(\d{1,2})$/.exec(cidr)
  if (!match) return null
  const base = parseIpv4(match[1])
  const length = Number(match[2])
  if (base === null || length > 32) return null
  const mask = prefixMask(length)
  return { length, mask, network: base & mask }
}

export function inCidr(ip: number, cidr: string): boolean {
  const prefix = parseCidr(cidr)
  return prefix !== null && (ip & prefix.mask) === prefix.network
}

export function indexIpv4Routes<T>() {
  type Entry = { value: T; order: number }
  const prefixes = new Map<number, { mask: number; networks: Map<number, Entry> }>()
  let nextOrder = 0

  return {
    add(cidr: string, value: T) {
      const prefix = parseCidr(cidr)
      if (prefix === null) return
      let bucket = prefixes.get(prefix.length)
      if (!bucket) {
        bucket = { mask: prefix.mask, networks: new Map() }
        prefixes.set(prefix.length, bucket)
      }
      if (!bucket.networks.has(prefix.network)) {
        bucket.networks.set(prefix.network, { value, order: nextOrder++ })
      }
    },
    find(ip: string): T | undefined {
      const address = parseIpv4(ip)
      if (address === null) return undefined
      // Overlapping subnets keep the dashboard's first-advertised priority.
      let first: Entry | undefined
      for (const { mask, networks } of prefixes.values()) {
        const entry = networks.get(address & mask)
        if (entry && (!first || entry.order < first.order)) first = entry
      }
      return first?.value
    },
  }
}
