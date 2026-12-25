import { type AccessMode, narrowerAccess, type Thread } from "./domain.ts"

const asked = new Map<string, AccessMode>()

export const trackAccessChange = async (threadId: string, mode: AccessMode, change: () => Promise<void>) => {
  asked.set(threadId, mode)
  try {
    await change()
  } finally {
    if (asked.get(threadId) === mode) asked.delete(threadId)
  }
}

export const accessToSend = ({ id, accessMode }: Pick<Thread, "id" | "accessMode">) =>
  narrowerAccess(accessMode, asked.get(id) ?? accessMode)
