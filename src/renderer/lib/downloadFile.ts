import { toast } from "sonner"
import { type SharedFileRef, safeFileName } from "../../shared/fileTransfer.ts"
import { m } from "../paraglide/messages.js"
import { blobFromDataUrl } from "./dataUrl.ts"
import { toastError } from "./errorMessage.ts"
import { callPromise, RpcError } from "./rpc.ts"
import { inBrowser } from "./runtime.ts"

const fileNameOf = (path: string) => path.split(/[\\/]/).at(-1) ?? path

const toastSaved = (path: string) =>
  toast.success(m.explorer_downloaded({ name: fileNameOf(path) }), {
    action: {
      label: m.panel_reveal(),
      onClick: () => void callPromise("shell.reveal", { path }).catch(toastError),
    },
  })

export const downloadFile = async (root: string, path: string) => {
  try {
    toastSaved((await callPromise("shell.download", { root, path })).path)
  } catch (cause) {
    toastError(cause)
  }
}

const fileGone = () => new RpcError({ tag: "SharedFileGoneError", message: "" })

const downloadInBrowser = async (ref: SharedFileRef) => {
  const found = await callPromise("sharedFiles.find", ref)
  if (found === null) throw fileGone()
  const chunks: Array<Blob> = []
  for (let offset = 0; offset < found.bytes;) {
    const { data } = await callPromise("sharedFiles.readChunk", { ...ref, offset })
    const chunk = blobFromDataUrl(`data:application/octet-stream;base64,${data}`)
    if (chunk.size === 0) throw fileGone()
    chunks.push(chunk)
    offset += chunk.size
  }
  const name = safeFileName(found.name)
  const url = URL.createObjectURL(new Blob(chunks, { type: "application/octet-stream" }))
  const link = document.createElement("a")
  link.href = url
  link.download = name
  link.click()
  setTimeout(() => URL.revokeObjectURL(url), 60_000)
  toast.success(m.explorer_downloaded({ name }))
}

export const downloadSharedFile = async (ref: SharedFileRef) => {
  try {
    if (inBrowser()) await downloadInBrowser(ref)
    else toastSaved((await callPromise("shell.downloadShared", ref)).path)
  } catch (cause) {
    toastError(cause)
  }
}
