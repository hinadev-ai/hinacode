const ID_PREFIX = "project-msg-"

export const projectMessageId = (unique: string) => `${ID_PREFIX}${unique}`

export const isProjectMessageId = (messageId: string) => messageId.startsWith(ID_PREFIX)

export const forwardedRuns = (
  messages: ReadonlyArray<{ readonly id: string; readonly role: string }>,
): ReadonlyMap<string, number> => {
  const runs = new Map<string, number>()
  let length = 0
  for (const [index, { id, role }] of messages.entries()) {
    length = role === "user" && isProjectMessageId(id) ? length + 1 : 0
    const next = messages[index + 1]
    if (length > 0 && !(next?.role === "user" && isProjectMessageId(next.id))) runs.set(id, length)
  }
  return runs
}
