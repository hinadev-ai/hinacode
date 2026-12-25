import { create } from "zustand"
import type { FileTransfer, TransferSource } from "../../shared/fileTransfer.ts"
import { callPromise, type EnvironmentId } from "../lib/rpc.ts"

export interface SendDraft {
  readonly sources: ReadonlyArray<TransferSource>
  readonly from: EnvironmentId
}

interface FileTransfersState {
  readonly draft: SendDraft | null
  readonly shown: Readonly<Record<string, FileTransfer>>
  readonly compose: (draft: SendDraft) => void
  readonly close: () => void
  readonly send: (draft: SendDraft, machine: EnvironmentId) => Promise<void>
  readonly update: (transfer: FileTransfer) => void
  readonly forget: (id: string) => void
  readonly load: () => Promise<void>
  readonly dismiss: (id: string) => Promise<void>
}

const byId = (transfers: ReadonlyArray<FileTransfer>) =>
  Object.fromEntries(transfers.map((transfer) => [transfer.id, transfer]))

export const useFileTransfers = create<FileTransfersState>()((set, get) => ({
  draft: null,
  shown: {},
  compose: (draft) => set({ draft }),
  close: () => set({ draft: null }),
  send: async (draft, machine) => {
    const { id } = await callPromise("fileTransfers.start", { sources: draft.sources, machine })
    const started = (await callPromise("fileTransfers.list", undefined)).filter((transfer) => transfer.id === id)
    set({ shown: { ...get().shown, ...byId(started) } })
  },
  update: (transfer) => set({ shown: { ...get().shown, [transfer.id]: transfer } }),
  forget: (id) => {
    const { [id]: _dismissed, ...shown } = get().shown
    set({ shown })
  },
  load: async () => {
    const transfers = await callPromise("fileTransfers.list", undefined)
    set({ shown: { ...get().shown, ...byId(transfers) } })
  },
  dismiss: async (id) => {
    get().forget(id)
    await callPromise("fileTransfers.dismiss", { id })
  },
}))

export const chooseFilesToSend = async () => {
  const paths = await callPromise("dialog.pickFiles", undefined)
  return paths.map((path): TransferSource => ({ path }))
}
