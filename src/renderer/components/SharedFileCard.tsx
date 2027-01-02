import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { FileIcon, SpinnerIcon } from "@hinacode/icons"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { useId, useTransition } from "react"
import { RiDownload2Line } from "react-icons/ri"
import { isShareFileTool, type SharedFile, sharedFileIn, tooLargeToShare, toolArgument } from "../../shared/agent.ts"
import { type Message, type MessagePart, sharesFile } from "../../shared/domain.ts"
import { SHARED_FILE_LIMIT } from "../../shared/fileTransfer.ts"
import { downloadSharedFile } from "../lib/downloadFile.ts"
import { extensionOf } from "../lib/filePreview.ts"
import { sharedFileAtom } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { formatBytes } from "./AttachmentView.tsx"
import { Highlighted } from "./FindHighlight.tsx"
import { formatOutput } from "./MessagePart.tsx"

type ToolCall = Extract<MessagePart, { type: "tool_call" }>

export const sharedFileOf = (part: MessagePart): SharedFile | null =>
  part.type === "tool_call" && sharesFile(part) ? sharedFileIn(formatOutput(part.output)) : null

export const isTooLargeShare = (call: ToolCall) => {
  if (!isShareFileTool(call.name) || call.status !== "error" || call.output === undefined) return false
  const path = toolArgument(call.input, "path")
  return typeof path === "string" && formatOutput(call.output).includes(tooLargeToShare(path, SHARED_FILE_LIMIT))
}

const nameOf = (call: ToolCall, fileName: string) => {
  const given = toolArgument(call.input, "name")
  return typeof given === "string" && given.trim() !== "" ? given.trim() : fileName
}

const MAX_TYPE_LENGTH = 5

const typeOf = (name: string) => {
  const extension = extensionOf(name)
  return extension === "" || extension.length > MAX_TYPE_LENGTH ? null : extension.toUpperCase()
}

const card = "flex w-72 max-w-full min-w-0 items-center gap-3 rounded-xl bg-muted p-2.5 text-start"

function CardText({
  name,
  fileName,
  detail,
  detailId,
}: {
  name: string
  fileName: string
  detail: string
  detailId?: string
}) {
  const type = typeOf(fileName)
  return (
    <>
      <span
        id={detailId && `${detailId}-type`}
        className="grid h-10 min-w-10 shrink-0 place-items-center rounded-lg bg-foreground/5 px-1.5 text-xs font-medium text-muted-foreground"
      >
        {type ?? <FileIcon aria-hidden className="size-5" />}
      </span>
      <span className="flex min-w-0 flex-1 flex-col">
        <span
          dir="auto"
          className="truncate text-sm font-medium"
          title={name === fileName ? name : `${name}\n${fileName}`}
        >
          <Highlighted text={name} />
        </span>
        <span id={detailId} className="text-xs wrap-break-word text-muted-foreground">
          {detail}
        </span>
      </span>
    </>
  )
}

export function TooLargeFileCard({ call }: { call: ToolCall }) {
  const path = toolArgument(call.input, "path")
  const fileName = typeof path === "string" ? (path.split(/[\\/]/).at(-1) ?? path) : m.shared_file_type_unknown()
  return (
    <div data-slot="shared-file" className={cn(card, "text-muted-foreground")}>
      <CardText
        name={nameOf(call, fileName)}
        fileName={fileName}
        detail={m.shared_file_too_large({ limit: SHARED_FILE_LIMIT })}
      />
    </div>
  )
}

export function SharedFileCard({
  message,
  call,
  file,
}: {
  message: Pick<Message, "id" | "threadId">
  call: ToolCall
  file: SharedFile
}) {
  const detailId = useId()
  const [downloading, startDownload] = useTransition()
  const stored = sharedFileAtom(message.threadId, message.id, call.callId)
  const gone = AsyncResult.getOrElse(useAtomValue(stored), () => undefined) === null
  const refresh = useAtomRefresh(stored)
  const name = nameOf(call, file.name)

  const download = () => {
    if (downloading) return
    startDownload(async () => {
      await downloadSharedFile({ threadId: message.threadId, messageId: message.id, callId: call.callId })
      refresh()
    })
  }

  const content = (
    <CardText
      name={name}
      fileName={file.name}
      detailId={detailId}
      detail={gone ? m.shared_file_gone() : downloading ? m.shared_file_downloading() : formatBytes(file.bytes)}
    />
  )

  if (gone)
    return (
      <div data-slot="shared-file" className={cn(card, "text-muted-foreground")}>
        {content}
      </div>
    )

  return (
    <button
      type="button"
      data-slot="shared-file"
      aria-label={m.shared_file_download({ name })}
      aria-describedby={`${detailId}-type ${detailId}`}
      aria-disabled={downloading || undefined}
      aria-busy={downloading || undefined}
      onClick={download}
      className={cn(
        card,
        "group/card pressable outline-none hover:bg-[color-mix(in_oklch,var(--muted),var(--foreground)_4%)] focus-visible:ring-2 focus-visible:ring-ring",
      )}
    >
      {content}
      <span className="grid size-8 shrink-0 place-items-center rounded-lg text-muted-foreground group-hover/card:bg-foreground/5 group-hover/card:text-foreground">
        {downloading ? (
          <SpinnerIcon aria-hidden className="size-4 animate-spin motion-reduce:animate-none" />
        ) : (
          <RiDownload2Line aria-hidden className="size-4" />
        )}
      </span>
    </button>
  )
}
