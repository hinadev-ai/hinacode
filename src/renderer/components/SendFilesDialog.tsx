import { cn } from "cn"
import { useId, useRef, useState, useTransition } from "react"
import type { TransferSource } from "../../shared/fileTransfer.ts"
import { type Cloud, useClouds } from "../lib/environments.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import type { EnvironmentId } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { chooseFilesToSend, type SendDraft, useFileTransfers } from "../stores/fileTransfers.ts"
import { returnFocus } from "../stores/ui.ts"
import { EnvironmentStatusText } from "./EnvironmentStatusText.tsx"
import { fileIcon } from "./fileIcon.ts"
import { Button } from "./ui/button.tsx"
import {
  Dialog,
  DialogClose,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "./ui/dialog.tsx"
import { FieldError } from "./ui/field.tsx"
import { RadioGroup, RadioGroupItem } from "./ui/radio-group.tsx"
import { CloseIcon, ComputerIcon, LaptopIcon, PlusIcon } from "@hinacode/icons"

const HERE = "here"

const nameOf = ({ path }: TransferSource) => path.split(/[\\/]/).at(-1) ?? path

const keyOf = (source: TransferSource) => JSON.stringify(source)

interface Destination {
  readonly value: string
  readonly cloud: Cloud | null
}

export function SendFilesDialog() {
  const draft = useFileTransfers((state) => state.draft)
  const close = useFileTransfers((state) => state.close)
  const popup = useRef<HTMLDivElement>(null)
  return (
    <Dialog open={draft !== null} onOpenChange={(open) => !open && close()}>
      <DialogContent
        ref={popup}
        className="max-w-md"
        initialFocus={() =>
          popup.current?.querySelector<HTMLElement>("[role=radio]:not([data-disabled])") ?? popup.current ?? true
        }
        finalFocus={returnFocus}
      >
        {draft && <SendFilesForm draft={draft} onSent={close} />}
      </DialogContent>
    </Dialog>
  )
}

function SendFilesForm({ draft, onSent }: { draft: SendDraft; onSent: () => void }) {
  const clouds = useClouds()
  const compose = useFileTransfers((state) => state.compose)
  const [picked, setPicked] = useState<string | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [pending, startTransition] = useTransition()
  const labelId = useId()

  const destinations: ReadonlyArray<Destination> = [
    ...(draft.from === null ? [] : [{ value: HERE, cloud: null }]),
    ...clouds.filter((cloud) => cloud.id !== draft.from).map((cloud) => ({ value: cloud.id, cloud })),
  ]
  const ready = destinations.filter(({ cloud }) => cloud === null || cloud.status === "connected")
  const chosen = ready.find(({ value }) => value === picked) ?? (ready.length === 1 ? ready[0] : undefined)

  const addFiles = async () => {
    try {
      const known = new Set(draft.sources.map(keyOf))
      const added = (await chooseFilesToSend()).filter((source) => !known.has(keyOf(source)))
      if (added.length > 0) compose({ ...draft, sources: [...draft.sources, ...added] })
    } catch (cause) {
      setError(errorMessage(cause))
    }
  }

  const send = (machine: EnvironmentId) =>
    startTransition(async () => {
      setError(null)
      try {
        await useFileTransfers.getState().send(draft, machine)
        onSent()
      } catch (cause) {
        setError(errorMessage(cause))
      }
    })

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault()
        if (chosen) send(chosen.cloud?.id ?? null)
      }}
      className="flex min-w-0 flex-col gap-4"
    >
      <DialogHeader>
        <DialogTitle>{m.send_files_title()}</DialogTitle>
        <DialogDescription>{m.send_files_where()}</DialogDescription>
      </DialogHeader>
      <div className="flex min-w-0 flex-col gap-1">
        <ul className="flex max-h-40 scrollbar-gutter-stable flex-col overflow-y-auto pb-1">
          {draft.sources.map((source) => {
            const Icon = fileIcon(nameOf(source))
            return (
              <li key={keyOf(source)} className="flex min-h-7 items-center gap-2">
                <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
                <span className="min-w-0 flex-1 truncate" title={source.path}>
                  {nameOf(source)}
                </span>
                <Button
                  type="button"
                  variant="ghost"
                  size="icon-xs"
                  aria-label={m.send_files_remove({ name: nameOf(source) })}
                  onClick={() => compose({ ...draft, sources: draft.sources.filter((other) => other !== source) })}
                >
                  <CloseIcon aria-hidden />
                </Button>
              </li>
            )
          })}
        </ul>
        {draft.from === null && (
          <Button type="button" variant="outline" size="sm" className="self-start" action={addFiles}>
            <PlusIcon aria-hidden />
            {m.send_files_add()}
          </Button>
        )}
      </div>
      <div className="flex min-w-0 flex-col gap-2">
        <p id={labelId} className="font-medium">
          {m.send_files_to()}
        </p>
        {destinations.length === 0 ? (
          <p className="text-muted-foreground">{m.send_files_no_machines()}</p>
        ) : (
          <RadioGroup
            aria-labelledby={labelId}
            value={chosen?.value ?? null}
            onValueChange={(value) => startTransition(() => setPicked(String(value)))}
            className="max-h-56 scrollbar-gutter-stable gap-1 overflow-y-auto"
          >
            {destinations.map((destination) => (
              <DestinationRow
                key={destination.value}
                destination={destination}
                disabled={!ready.includes(destination)}
              />
            ))}
          </RadioGroup>
        )}
      </div>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>{m.common_cancel()}</DialogClose>
        <Button type="submit" disabled={chosen === undefined || draft.sources.length === 0 || pending}>
          {m.send_files_send()}
        </Button>
      </DialogFooter>
    </form>
  )
}

function DestinationRow({ destination: { value, cloud }, disabled }: { destination: Destination; disabled: boolean }) {
  const id = useId()
  const Icon = cloud === null ? LaptopIcon : ComputerIcon
  return (
    <label
      htmlFor={id}
      className={cn(
        "flex min-h-9 items-center gap-2.5 rounded-lg px-2.5 has-data-checked:bg-accent",
        disabled ? "cursor-not-allowed text-muted-foreground" : "hover:bg-muted",
      )}
    >
      <RadioGroupItem id={id} value={value} disabled={disabled} />
      <Icon aria-hidden className="size-4 shrink-0 text-muted-foreground" />
      <span className="min-w-0 flex-1 truncate">{cloud?.name ?? m.environment_this_machine()}</span>
      {cloud && (
        <span className="shrink-0 text-xs text-muted-foreground">
          <EnvironmentStatusText status={cloud.status} />
        </span>
      )}
    </label>
  )
}
