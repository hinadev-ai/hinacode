import { cn } from "cn"
import { useState, useTransition } from "react"
import { attachmentUrl } from "../../shared/channels.ts"
import type { PickedDeviceElement } from "../../shared/device.ts"
import type { Attachment, PickedElement } from "../../shared/domain.ts"
import { deviceElementLabel, elementLabel } from "../lib/elementPicker.ts"
import { useOpenThreadEnvironment } from "../lib/environments.ts"
import { toastError } from "../lib/errorMessage.ts"
import { callPromise } from "../lib/rpc.ts"
import { inBrowser } from "../lib/runtime.ts"
import { m } from "../paraglide/messages.js"
import { getLocale } from "../paraglide/runtime.js"
import { Button } from "./ui/button.tsx"
import { Dialog, DialogContent, DialogTitle, DialogTrigger } from "./ui/dialog.tsx"
import { CloseIcon, FileIcon, PencilIcon } from "@hinacode/icons"
import { localFileUrl } from "../lib/localFiles.ts"
import { resourceUrl } from "../lib/resourceUrl.ts"

const format = (value: number, unit: string, unitDisplay: "short" | "long" = "short") =>
  new Intl.NumberFormat(getLocale(), { style: "unit", unit, unitDisplay, maximumFractionDigits: 1 }).format(value)

export const formatBytes = (bytes: number) => {
  if (bytes >= 1024 ** 3) return format(bytes / 1024 ** 3, "gigabyte")
  if (bytes >= 1024 ** 2) return format(bytes / 1024 ** 2, "megabyte")
  if (bytes >= 1024) return format(bytes / 1024, "kilobyte")
  return format(bytes, "byte", "long")
}

export function AttachmentView({ attachment }: { attachment: Attachment }) {
  if (attachment.kind === "image") return <ImageAttachment attachment={attachment} />
  return <FileAttachment attachment={attachment} />
}

export function ActivityImageThumbnail({ attachment }: { attachment: Attachment }) {
  if (attachment.kind !== "image") return null
  return <ImageAttachment attachment={attachment} compact />
}

function FileAttachment({ attachment }: { attachment: Attachment }) {
  const [revealing, startRevealing] = useTransition()
  if (inBrowser()) return <FileChip attachment={attachment} />
  return (
    <button
      type="button"
      disabled={revealing}
      onClick={() => startRevealing(() => callPromise("shell.reveal", { path: attachment.path }).catch(toastError))}
      title={m.attachment_reveal({ name: attachment.name })}
      className="rounded-lg pressable outline-none focus-visible:ring-2 focus-visible:ring-ring"
    >
      <FileChip attachment={attachment} />
    </button>
  )
}

const pickedLabel = ({ element, deviceElement }: Attachment) =>
  element ? elementLabel(element) : deviceElement ? deviceElementLabel(deviceElement.element) : null

const useAttachmentSrc = (attachment: Attachment) => {
  const environment = useOpenThreadEnvironment()
  return localFileUrl(attachment) ?? resourceUrl(attachmentUrl(attachment.path, environment))
}

function ImageAttachment({ attachment, compact = false }: { attachment: Attachment; compact?: boolean }) {
  const { element, deviceElement } = attachment
  const src = useAttachmentSrc(attachment)
  const [missing, setMissing] = useState(false)
  const picked = pickedLabel(attachment)
  const title = picked ?? attachment.name
  if (missing) return compact ? null : <FileChip attachment={attachment} gone />
  return (
    <Dialog>
      <DialogTrigger
        title={m.attachment_open_image({ name: title })}
        aria-label={m.attachment_open_image({ name: title })}
        className={cn(
          "pressable outline-none focus-visible:ring-2 focus-visible:ring-ring",
          compact ? "block shrink-0 rounded-sm" : "rounded-lg",
        )}
      >
        {compact ? (
          <img
            src={src}
            alt={attachment.name}
            onError={() => setMissing(true)}
            className="h-7 w-11 rounded-sm border border-border bg-muted/40 object-cover shadow-2xs"
          />
        ) : (
          <Preview attachment={attachment} onError={() => setMissing(true)} />
        )}
      </DialogTrigger>
      <DialogContent className="max-w-4xl">
        <DialogTitle className={cn("truncate pr-8", picked !== null && "font-mono text-sm")}>{title}</DialogTitle>
        <img
          src={src}
          alt={attachment.name}
          className={cn("max-h-[70vh] rounded-md object-contain", picked !== null ? "mx-auto max-w-full" : "w-full")}
        />
        {element && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">{m.attachment_element_url()}</dt>
            <dd className="truncate font-mono">{element.url}</dd>
            <dt className="text-muted-foreground">{m.attachment_element_selector()}</dt>
            <dd className="truncate font-mono">{element.selector}</dd>
          </dl>
        )}
        {deviceElement && (
          <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs">
            <dt className="text-muted-foreground">{m.attachment_device()}</dt>
            <dd className="truncate">{deviceElement.device}</dd>
            <dt className="text-muted-foreground">{m.attachment_device_role()}</dt>
            <dd className="truncate font-mono">{deviceElement.element.role}</dd>
            {deviceElement.element.identifier && (
              <>
                <dt className="text-muted-foreground">{m.attachment_device_identifier()}</dt>
                <dd className="truncate font-mono">{deviceElement.element.identifier}</dd>
              </>
            )}
          </dl>
        )}
      </DialogContent>
    </Dialog>
  )
}

function Preview({ attachment, onError }: { attachment: Attachment; onError?: () => void }) {
  if (attachment.element) return <ElementChip attachment={attachment} element={attachment.element} onError={onError} />
  if (attachment.deviceElement) {
    return <DeviceElementChip attachment={attachment} picked={attachment.deviceElement} onError={onError} />
  }
  return attachment.kind === "image" ? (
    <Thumbnail attachment={attachment} onError={onError} />
  ) : (
    <FileChip attachment={attachment} />
  )
}

export function PendingAttachment({
  attachment,
  onRemove,
  onEdit,
}: {
  attachment: Attachment
  onRemove: () => void
  onEdit?: () => void
}) {
  const picked = pickedLabel(attachment)
  return (
    <div className="relative">
      {onEdit && attachment.kind === "image" ? (
        <button
          type="button"
          onClick={onEdit}
          aria-label={m.attachment_edit({ name: picked ?? attachment.name })}
          title={m.attachment_edit({ name: picked ?? attachment.name })}
          className="group/edit relative block rounded-lg pressable outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          <Preview attachment={attachment} />
          <span
            aria-hidden
            className="absolute right-1 bottom-1 grid size-5 place-items-center rounded-full bg-background/90 text-foreground opacity-0 shadow-sm ring-1 ring-border transition-opacity duration-150 group-hover/edit:opacity-100 group-focus-visible/edit:opacity-100 motion-reduce:transition-none"
          >
            <PencilIcon className="size-3" />
          </span>
        </button>
      ) : (
        <Preview attachment={attachment} />
      )}
      <Button
        type="button"
        size="icon-xs"
        variant="secondary"
        onClick={onRemove}
        aria-label={m.attachment_remove({
          name: picked === null ? attachment.name : m.attachment_element({ element: picked }),
        })}
        className="absolute -top-1.5 -right-1.5 rounded-full border border-border"
      >
        <CloseIcon aria-hidden />
      </Button>
    </div>
  )
}

function Thumbnail({ attachment, onError }: { attachment: Attachment; onError?: () => void }) {
  const src = useAttachmentSrc(attachment)
  return (
    <img
      src={src}
      alt={attachment.name}
      onError={onError}
      className="size-16 rounded-lg border border-border object-cover"
    />
  )
}

export function FileChip({ attachment, gone = false }: { attachment: Attachment; gone?: boolean }) {
  return (
    <span
      data-gone={gone}
      className="flex h-16 max-w-56 items-center gap-2 rounded-lg border border-border bg-background/50 px-3 text-left text-xs data-[gone=true]:border-dashed data-[gone=true]:bg-transparent data-[gone=true]:text-muted-foreground"
    >
      <FileIcon aria-hidden className="size-5 shrink-0 text-muted-foreground" />
      <span className="flex min-w-0 flex-col">
        <span className="truncate font-medium" title={attachment.name}>
          {attachment.name}
        </span>
        <span className="text-muted-foreground">{gone ? m.attachment_gone() : formatBytes(attachment.bytes)}</span>
      </span>
    </span>
  )
}

function ElementChip({
  attachment,
  element,
  onError,
}: {
  attachment: Attachment
  element: PickedElement
  onError?: () => void
}) {
  const url = URL.parse(element.url)
  const tag = elementLabel(element)
  const src = useAttachmentSrc(attachment)
  return (
    <span className="flex h-16 w-64 items-center gap-2 overflow-hidden rounded-lg border border-border bg-background/50 pr-3 text-left text-xs">
      <img
        src={src}
        alt={m.attachment_element({ element: tag })}
        onError={onError}
        className="h-full w-20 shrink-0 border-r border-border bg-muted object-contain p-1"
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-mono font-medium" title={element.selector}>
          {tag}
        </span>
        <span className="truncate text-muted-foreground" title={element.url}>
          {url ? `${url.host}${url.pathname}` : element.url}
        </span>
      </span>
    </span>
  )
}

function DeviceElementChip({
  attachment,
  picked,
  onError,
}: {
  attachment: Attachment
  picked: PickedDeviceElement
  onError?: () => void
}) {
  const label = deviceElementLabel(picked.element)
  const src = useAttachmentSrc(attachment)
  return (
    <span className="flex h-16 w-64 items-center gap-2 overflow-hidden rounded-lg border border-border bg-background/50 pr-3 text-left text-xs">
      <img
        src={src}
        alt={m.attachment_element({ element: label })}
        onError={onError}
        className="h-full w-20 shrink-0 border-r border-border bg-muted object-contain p-1"
      />
      <span className="flex min-w-0 flex-col gap-0.5">
        <span className="truncate font-mono font-medium" title={label}>
          {label}
        </span>
        <span className="truncate text-muted-foreground" title={picked.device}>
          {picked.device} · {picked.element.role}
        </span>
      </span>
    </span>
  )
}
