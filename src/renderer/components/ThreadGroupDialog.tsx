import { CheckIcon } from "@hinacode/icons"
import { type FormEvent, startTransition, useId, useState } from "react"
import { ThreadGroupColor } from "../../shared/domain.ts"
import { threadGroupColorVar } from "../lib/threadGroups.ts"
import { cn } from "../lib/utils.ts"
import { m } from "../paraglide/messages.js"
import { Button } from "./ui/button.tsx"
import { Dialog, DialogClose, DialogContent, DialogFooter, DialogHeader, DialogTitle } from "./ui/dialog.tsx"
import { Field, FieldLabel } from "./ui/field.tsx"
import { Input } from "./ui/input.tsx"

interface ThreadGroupDialogProps {
  readonly name?: string
  readonly color?: ThreadGroupColor
  readonly open: boolean
  readonly onOpenChange: (open: boolean) => void
  readonly onSubmit: (result: { readonly name: string; readonly color: ThreadGroupColor }) => void
}

const colorLabels = {
  default: m.thread_group_color_default,
  blue: m.thread_group_color_blue,
  green: m.thread_group_color_green,
  amber: m.thread_group_color_amber,
  rose: m.thread_group_color_rose,
  purple: m.thread_group_color_purple,
} as const satisfies Record<ThreadGroupColor, () => string>

export function ThreadGroupDialog({ name, color, open, onOpenChange, onSubmit }: ThreadGroupDialogProps) {
  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-w-md">
        <ThreadGroupForm
          currentName={name}
          currentColor={color ?? "default"}
          onSubmit={(result) => {
            onOpenChange(false)
            onSubmit(result)
          }}
        />
      </DialogContent>
    </Dialog>
  )
}

function ThreadGroupForm({
  currentName,
  currentColor,
  onSubmit,
}: {
  readonly currentName: string | undefined
  readonly currentColor: ThreadGroupColor
  readonly onSubmit: (result: { readonly name: string; readonly color: ThreadGroupColor }) => void
}) {
  const [name, setName] = useState(currentName ?? "")
  const [color, setColor] = useState<ThreadGroupColor>(currentColor)
  const inputId = useId()
  const radioName = useId()
  const colorLabelId = useId()

  const submit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const trimmed = name.trim()
    if (trimmed === "") return
    onSubmit({ name: trimmed, color })
  }

  return (
    <form onSubmit={submit} className="flex min-w-0 flex-col gap-4">
      <DialogHeader>
        <DialogTitle>
          {currentName === undefined ? m.thread_group_create_title() : m.thread_group_rename_title()}
        </DialogTitle>
      </DialogHeader>
      <Field>
        <FieldLabel htmlFor={inputId}>{m.thread_group_name_label()}</FieldLabel>
        <Input
          id={inputId}
          value={name}
          onChange={(event) => setName(event.target.value)}
          placeholder={m.thread_group_name_placeholder()}
          maxLength={80}
          autoComplete="off"
        />
      </Field>
      <Field>
        <FieldLabel id={colorLabelId}>{m.thread_group_color_label()}</FieldLabel>
        <div role="radiogroup" aria-labelledby={colorLabelId} className="flex items-center gap-2 pt-0.5">
          {ThreadGroupColor.literals.map((option) => {
            const selected = color === option
            const label = colorLabels[option]()
            return (
              <label
                key={option}
                title={label}
                style={{ backgroundColor: threadGroupColorVar[option] }}
                className={cn(
                  "flex size-6 cursor-pointer items-center justify-center rounded-full text-primary-foreground transition-transform focus-within:ring-2 focus-within:ring-ring focus-within:ring-offset-2 focus-within:ring-offset-background motion-reduce:transition-none",
                  selected
                    ? "scale-105 ring-2 ring-ring ring-offset-2 ring-offset-background"
                    : "opacity-75 hover:opacity-100",
                )}
              >
                <input
                  type="radio"
                  name={radioName}
                  value={option}
                  checked={selected}
                  aria-label={label}
                  onChange={() => startTransition(() => setColor(option))}
                  className="sr-only"
                />
                {selected && <CheckIcon aria-hidden className="size-3.5" />}
              </label>
            )
          })}
        </div>
      </Field>
      <DialogFooter>
        <DialogClose render={<Button variant="outline" />}>{m.common_cancel()}</DialogClose>
        <Button type="submit" disabled={name.trim() === ""}>
          {currentName === undefined ? m.group_dialog_create() : m.group_dialog_save()}
        </Button>
      </DialogFooter>
    </form>
  )
}
