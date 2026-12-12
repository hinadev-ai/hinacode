import { useAtomSet } from "@effect/atom-react"
import { useNavigate } from "@tanstack/react-router"
import {
  type ComponentProps,
  type FormEvent,
  type KeyboardEvent,
  startTransition,
  useActionState,
  useState,
} from "react"
import { createBotAtom, type EnvironmentId } from "../lib/rpc.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { startThread } from "../lib/startThread.ts"
import { m } from "../paraglide/messages.js"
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
import { Field, FieldError, FieldGroup, FieldLabel } from "./ui/field.tsx"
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

  const [error, submit, isPending] = useActionState(async (_: string | null, form: FormData) => {
    try {
      const bot = await createBot({
        environment,
        name: name.trim(),
        purpose: String(form.get("purpose") ?? "").trim(),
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
          <Input
            id="bot-name"
            required
            maxLength={64}
            autoComplete="off"
            value={name}
            onChange={(event) => setName(event.target.value)}
            placeholder={m.bot_name_placeholder()}
          />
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
