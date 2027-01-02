import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { CloudIcon, LaptopIcon } from "@hinacode/icons"
import { AsyncResult } from "effect/reactivity"
import { useNavigate } from "@tanstack/react-router"
import { cn } from "cn"
import {
  type ComponentProps,
  type FormEvent,
  type KeyboardEvent,
  startTransition,
  useActionState,
  useState,
} from "react"
import type { ProjectPlacement } from "../../shared/domain.ts"
import type { ProjectIconId } from "../../shared/projectIcons.ts"
import { environmentOf } from "../lib/environments.ts"
import { createBotAtom, type EnvironmentId, projectsAtom } from "../lib/rpc.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { startThread } from "../lib/startThread.ts"
import { m } from "../paraglide/messages.js"
import { ProjectIconPicker } from "./bots/ProjectIconPicker.tsx"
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
import { Checkbox } from "./ui/checkbox.tsx"
import { Field, FieldError, FieldGroup, FieldLabel, FieldLegend, FieldSet } from "./ui/field.tsx"
import { Input } from "./ui/input.tsx"
import { Textarea } from "./ui/textarea.tsx"
import { useDefaultEnvironment, WhereField } from "./WhereField.tsx"

interface BotDialogProps {
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly finalFocus?: ComponentProps<typeof DialogContent>["finalFocus"]
}

export function BotDialog({ open, onOpenChange, finalFocus }: BotDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-lg" finalFocus={finalFocus}>
        <DialogHeader>
          <DialogTitle>{m.bot_dialog_title()}</DialogTitle>
          <DialogDescription>{m.bot_dialog_description()}</DialogDescription>
        </DialogHeader>
        <BotForm onCreated={() => onOpenChange(false)} />
      </DialogContent>
    </Dialog>
  )
}

const submitOnEnter = (event: KeyboardEvent<HTMLTextAreaElement>) => {
  if (event.nativeEvent.isComposing || event.key !== "Enter" || event.shiftKey) return
  event.preventDefault()
  event.currentTarget.form?.requestSubmit()
}

function BotForm({ onCreated }: { onCreated: () => void }) {
  const createBot = useAtomSet(createBotAtom, { mode: "promise" })
  const navigate = useNavigate()
  const defaultEnvironment = useDefaultEnvironment()
  const [environment, setEnvironment] = useState<EnvironmentId>(defaultEnvironment)
  const [name, setName] = useState("")
  const [icon, setIcon] = useState<ProjectIconId | null>(null)
  const [placement, setPlacement] = useState<ProjectPlacement | null>(null)
  const folders = AsyncResult.getOrElse(useAtomValue(projectsAtom), () => []).filter(
    (project) => project.kind === "folder" && environmentOf(project) === environment,
  )

  const [error, submit, isPending] = useActionState(async (_: string | null, form: FormData) => {
    try {
      const bot = await createBot({
        environment,
        name: name.trim(),
        purpose: String(form.get("purpose") ?? "").trim(),
        folderIds: form.getAll("folder").map(String),
        placement,
        icon,
      })
      onCreated()
      void startThread(bot, navigate)
    } catch (cause) {
      return errorMessage(cause)
    }
    return null
  }, null)

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (name.trim() === "" || isPending) return
    const form = new FormData(event.currentTarget)
    startTransition(() => submit(form))
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-4">
      <FieldGroup>
        <Field>
          <FieldLabel htmlFor="bot-name">{m.bot_name_label()}</FieldLabel>
          <div className="flex items-center gap-2">
            <ProjectIconPicker icon={icon} onChange={setIcon} className="shrink-0" />
            <Input
              id="bot-name"
              required
              maxLength={64}
              autoComplete="off"
              value={name}
              onChange={(event) => setName(event.target.value)}
              placeholder={m.bot_name_placeholder()}
            />
          </div>
        </Field>
        <Field>
          <FieldLabel htmlFor="bot-purpose">
            {m.bot_purpose_label()}
            <span className="font-normal text-muted-foreground">{m.project_setup_optional()}</span>
          </FieldLabel>
          <Textarea
            id="bot-purpose"
            name="purpose"
            rows={3}
            onKeyDown={submitOnEnter}
            placeholder={m.bot_purpose_placeholder()}
          />
        </Field>
        <WhereField editable value={environment} onChange={setEnvironment} />
        <Field>
          <FieldLabel>{m.bot_placement_label()}</FieldLabel>
          <fieldset aria-label={m.bot_placement_label()} className="grid grid-cols-4 gap-1 rounded-lg bg-muted p-1">
            {(
              [
                { value: "cloud", label: m.bot_placement_cloud },
                { value: "auto", label: m.bot_placement_auto },
                { value: "local", label: m.bot_placement_local },
                { value: null, label: m.bot_placement_default },
              ] as const
            ).map((choice) => {
              const selected = placement === choice.value
              return (
                <button
                  key={choice.value ?? "default"}
                  type="button"
                  aria-pressed={selected}
                  onClick={() => setPlacement(choice.value)}
                  className={cn(
                    "inline-flex h-8 items-center justify-center gap-1.5 rounded-md px-2 text-xs transition-[background-color,color,box-shadow] duration-150 ease-out outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none",
                    selected
                      ? "bg-background font-medium text-foreground shadow-xs ring-1 ring-border"
                      : "text-muted-foreground hover:text-foreground",
                  )}
                >
                  {choice.value === "cloud" && <CloudIcon aria-hidden className="size-3.5 shrink-0" />}
                  {choice.value === "local" && <LaptopIcon aria-hidden className="size-3.5 shrink-0" />}
                  <span className="truncate">{choice.label()}</span>
                </button>
              )
            })}
          </fieldset>
          <p className="text-xs text-muted-foreground">{m.bot_placement_hint()}</p>
        </Field>
        {folders.length > 0 && (
          <FieldSet key={environment ?? ""}>
            <FieldLegend variant="label">{m.bot_folders_label()}</FieldLegend>
            <div className="-mx-1 flex max-h-40 flex-col gap-2 overflow-y-auto px-1 py-1.5">
              {folders.map((folder) => (
                <Field key={folder.id} orientation="horizontal">
                  <Checkbox id={`bot-folder-${folder.id}`} name="folder" value={folder.id} />
                  <FieldLabel htmlFor={`bot-folder-${folder.id}`} className="min-w-0 font-normal">
                    <span className="truncate" title={folder.rootPath}>
                      {folder.name}
                    </span>
                  </FieldLabel>
                </Field>
              ))}
            </div>
          </FieldSet>
        )}
      </FieldGroup>
      {error && <FieldError>{error}</FieldError>}
      <DialogFooter>
        <DialogClose render={<Button type="button" variant="outline" />}>{m.common_cancel()}</DialogClose>
        <Button type="submit" disabled={name.trim() === "" || isPending}>
          {isPending ? m.bot_creating() : m.bot_submit()}
        </Button>
      </DialogFooter>
    </form>
  )
}
