import { SAVE_PENDING, SAVE_TIMEOUT_MS } from "../../shared/channels.ts"

type Save = () => Promise<unknown>

const saves = new Set<Save>()

export const savePending = async () => {
  await Promise.allSettled([...saves].map((save) => save()))
}

if (typeof window !== "undefined") {
  Object.assign(window, { [SAVE_PENDING]: savePending })
  window.addEventListener("pagehide", () => void savePending())
}

export const saveBeforeLeaving = (save: Save) => {
  saves.add(save)
  return () => {
    saves.delete(save)
  }
}

export const closeWindow = async () => {
  await Promise.race([savePending(), new Promise((resolve) => setTimeout(resolve, SAVE_TIMEOUT_MS))])
  window.close()
}
