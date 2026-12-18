const THREAD_ENTRY = /^\/thread\/([^/?#]+)$/

export const threadWindowEntry = (threadId: string) => `/thread/${encodeURIComponent(threadId)}`

export const threadIdOfWindowEntry = (entry: string | null): string | null => {
  const encoded = THREAD_ENTRY.exec(entry ?? "")?.[1]
  if (encoded === undefined) return null
  try {
    return decodeURIComponent(encoded)
  } catch {
    return null
  }
}
