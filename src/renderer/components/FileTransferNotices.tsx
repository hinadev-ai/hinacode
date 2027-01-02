import { useEffect } from "react"
import { toast } from "sonner"
import { useShallow } from "zustand/react/shallow"
import type { FileTransfer } from "../../shared/fileTransfer.ts"
import { useCloud } from "../lib/environments.ts"
import { toastError } from "../lib/errorMessage.ts"
import { callPromise, onPushEvent } from "../lib/rpc.ts"
import { inBrowser } from "../lib/runtime.ts"
import { m } from "../paraglide/messages.js"
import { useFileTransfers } from "../stores/fileTransfers.ts"
import { formatBytes } from "./AttachmentView.tsx"
import { CopyButton } from "./CopyButton.tsx"
import { Button } from "./ui/button.tsx"
import { CheckCircleIcon, CloseIcon, UploadIcon, XCircleIcon } from "@hinacode/icons"

const toastIdOf = (id: string) => `file-transfer:${id}`

export function useFileTransferNotices({ all }: { readonly all: boolean }) {
  const ids = useFileTransfers(useShallow((state) => Object.keys(state.shown)))

  useEffect(() => {
    if (inBrowser()) return
    const stop = onPushEvent((event) => {
      const { shown, update, forget } = useFileTransfers.getState()
      if (event.type === "fileTransfer.changed" && (all || event.transfer.id in shown)) update(event.transfer)
      if (event.type === "fileTransfer.dismissed") forget(event.id)
    })
    if (all) void useFileTransfers.getState().load().catch(toastError)
    return stop
  }, [all])

  useEffect(() => {
    for (const id of ids) {
      toast.custom(() => <FileTransferNotice id={id} />, { id: toastIdOf(id), duration: Infinity, dismissible: false })
    }
    return () => {
      const { shown } = useFileTransfers.getState()
      for (const id of ids) if (!(id in shown)) toast.dismiss(toastIdOf(id))
    }
  }, [ids])
}

const titleOf = ({ state, machine }: FileTransfer) => {
  const name = machine.self ? m.environment_this_machine_inline() : machine.name
  switch (state.status) {
    case "sending":
      return m.send_files_sending({ machine: name })
    case "done":
      return m.send_files_done({ machine: name })
    case "failed":
      return m.send_files_failed({ machine: name })
    case "cancelled":
      return m.send_files_cancelled({ machine: name })
  }
}

function StatusIcon({ status }: { status: FileTransfer["state"]["status"] }) {
  if (status === "done") return <CheckCircleIcon aria-hidden className="size-4 shrink-0 text-success" />
  if (status === "failed") return <XCircleIcon aria-hidden className="size-4 shrink-0 text-destructive" />
  return <UploadIcon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
}

export function FileTransferNotice({ id }: { id: string }) {
  const transfer = useFileTransfers((state) => state.shown[id])
  if (transfer === undefined) return null
  const { state, files, machine } = transfer
  const sending = state.status === "sending"
  const arrived = files.flatMap(({ path }) => (path === null ? [] : [path]))

  return (
    <section
      aria-label={titleOf(transfer)}
      className="relative flex w-(--width) flex-col gap-2 rounded-lg border bg-popover p-4 text-sm text-popover-foreground shadow-lg"
    >
      {!sending && (
        <Button
          variant="ghost"
          size="icon-xs"
          aria-label={m.common_close()}
          action={() => useFileTransfers.getState().dismiss(id).catch(toastError)}
          className="absolute top-2 right-2 text-muted-foreground"
        >
          <CloseIcon aria-hidden />
        </Button>
      )}
      <output className="flex min-w-0 items-center gap-2 pr-6 font-medium">
        <StatusIcon status={state.status} />
        <span className="min-w-0 truncate">{titleOf(transfer)}</span>
      </output>
      {sending && <Progress transfer={transfer} />}
      {state.status === "failed" && (
        <p
          role="alert"
          className="max-h-24 scrollbar-gutter-auto overflow-y-auto text-xs wrap-anywhere text-destructive"
        >
          {state.message}
        </p>
      )}
      {!sending && arrived.length > 0 && (
        <ul className="flex max-h-32 scrollbar-gutter-stable flex-col overflow-y-auto pb-1 text-xs text-muted-foreground">
          {arrived.map((path) => (
            <li key={path} className="flex min-w-0 items-center gap-1">
              <span className="min-w-0 flex-1 truncate font-mono" dir="rtl" title={path}>
                <bdi>{path}</bdi>
              </span>
              <CopyButton value={path} label={m.explorer_copy_path()} size="icon-xs" />
            </li>
          ))}
        </ul>
      )}
      <div className="flex justify-end gap-2 empty:hidden">
        {sending && (
          <Button
            variant="outline"
            size="sm"
            action={() => callPromise("fileTransfers.cancel", { id }).catch(toastError)}
          >
            {m.common_cancel()}
          </Button>
        )}
        {(state.status === "failed" || state.status === "cancelled") && (
          <Button
            variant="outline"
            size="sm"
            action={() => callPromise("fileTransfers.retry", { id }).catch(toastError)}
          >
            {m.common_retry()}
          </Button>
        )}
        {!sending && machine.self && arrived[0] !== undefined && (
          <Button
            variant="outline"
            size="sm"
            action={() => callPromise("shell.reveal", { path: arrived[0]! }).catch(toastError)}
          >
            {m.panel_reveal()}
          </Button>
        )}
      </div>
    </section>
  )
}

function Progress({ transfer: { files, machine } }: { transfer: FileTransfer }) {
  const cloud = useCloud(machine.id)
  const away = cloud !== undefined && cloud.status !== "connected"
  const index = files.findIndex(({ path }) => path === null)
  const file = files[index]
  if (file === undefined) return null
  const share = file.size ? file.sent / file.size : 0
  return (
    <div className="flex min-w-0 flex-col gap-1.5 text-xs text-muted-foreground">
      <p className="flex min-w-0 justify-between gap-3">
        <span className="min-w-0 truncate" title={file.name}>
          {file.name}
        </span>
        {files.length > 1 && (
          <span className="shrink-0 tabular-nums">
            {m.send_files_position({ index: index + 1, count: files.length })}
          </span>
        )}
      </p>
      <progress
        aria-label={file.name}
        value={share}
        className="h-1 w-full appearance-none overflow-hidden rounded-full bg-muted [&::-webkit-progress-bar]:bg-muted [&::-webkit-progress-value]:rounded-full [&::-webkit-progress-value]:bg-primary"
      />
      <p className="tabular-nums">
        {away
          ? m.send_files_reconnecting({ machine: machine.name })
          : file.size === null
            ? m.send_files_waiting()
            : m.send_files_progress({ sent: formatBytes(file.sent), total: formatBytes(file.size) })}
      </p>
    </div>
  )
}
