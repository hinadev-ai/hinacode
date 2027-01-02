import type { FsFileContent } from "@shared/domain.ts"

export const CACHE_LIMIT_BYTES = 500 * 1024 * 1024
export const TEXT_LIMIT_BYTES = 1024 * 1024
const BINARY_SNIFF_BYTES = 8000

interface CacheEntry {
  readonly size: number
  readonly savedAt: number
}

export function evictions<E extends CacheEntry>(entries: readonly E[], incoming: number, limit = CACHE_LIMIT_BYTES): E[] {
  let total = entries.reduce((sum, { size }) => sum + size, incoming)
  return [...entries]
    .sort((a, b) => a.savedAt - b.savedAt)
    .filter(({ size }) => {
      if (total <= limit) return false
      total -= size
      return true
    })
}

export function fileText(start: Uint8Array, size: number): FsFileContent {
  const binary = start.subarray(0, BINARY_SNIFF_BYTES).includes(0)
  const truncated = start.length < size
  return { content: binary ? "" : new TextDecoder().decode(start, { stream: truncated }), binary, truncated }
}
