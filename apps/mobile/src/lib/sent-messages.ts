export function sentMessages() {
  const waiting = new Set<string>()
  return {
    add: (id: string) => {
      waiting.add(id)
    },
    clear: () => waiting.clear(),
    appearedIn: (messageIds: readonly string[]) => {
      const appeared = messageIds.filter((id) => waiting.has(id))
      for (const id of appeared) waiting.delete(id)
      return appeared.length > 0
    },
  }
}
