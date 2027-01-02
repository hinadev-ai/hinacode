import { type FormEvent, startTransition, useActionState, useId, useState } from "react"
import { SECRET_NAME } from "../../shared/mentions.ts"
import { type DetectedSecret, maskSecret } from "../../shared/secretDetection.ts"
import { errorMessage } from "../lib/errorMessage.ts"
import { callPromise } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { Button } from "./ui/button.tsx"
import { FieldError } from "./ui/field.tsx"
import { Input } from "./ui/input.tsx"
import { Popover, PopoverContent, PopoverTitle, PopoverTrigger } from "./ui/popover.tsx"
import { Tooltip, TooltipContent, TooltipTrigger } from "./ui/tooltip.tsx"
import { KeyIcon } from "@hinacode/icons"

const nameProblem = (name: string, others: ReadonlyArray<string>) =>
  !SECRET_NAME.test(name) ? m.secret_name_invalid() : others.includes(name) ? m.secret_name_taken() : null

export function PastedSecretsReview({
  secrets,
  onSave,
  onKeep,
}: {
  secrets: ReadonlyArray<DetectedSecret>
  onSave: (named: ReadonlyArray<DetectedSecret>) => Promise<string | null>
  onKeep: () => void
}) {
  const titleId = useId()
  const [names, setNames] = useState<Readonly<Record<string, string>>>({})
  const named = secrets.map((secret) => ({ ...secret, name: names[secret.match] ?? secret.name }))
  const problems = named.map(({ name }, index) =>
    nameProblem(
      name,
      named.slice(0, index).map((other) => other.name),
    ),
  )
  const [error, save, isPending] = useActionState(() => onSave(named), null)

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (problems.every((problem) => problem === null)) startTransition(save)
  }

  return (
    <form
      aria-labelledby={titleId}
      onSubmit={onSubmit}
      className="mb-2 flex flex-col gap-2 rounded-xl border border-attention/40 bg-attention/5 p-3 transition-[opacity,translate] duration-200 ease-out starting:opacity-0 motion-safe:starting:translate-y-1"
    >
      <h2 id={titleId} className="flex items-center gap-2 text-sm font-semibold">
        <KeyIcon aria-hidden className="size-4 text-attention" />
        {m.secret_paste_title({ count: secrets.length })}
      </h2>
      <ul className="flex flex-col gap-1.5">
        {named.map(({ match, value, name }, index) => (
          <li key={match} className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <code className="w-28 shrink-0 truncate font-mono text-xs text-muted-foreground">{maskSecret(value)}</code>
            <Input
              aria-label={m.secret_paste_name({ masked: maskSecret(value) })}
              aria-invalid={problems[index] !== null}
              value={name}
              onChange={(event) => setNames({ ...names, [match]: event.target.value })}
              autoComplete="off"
              spellCheck={false}
              className="h-7 w-60 font-mono"
            />
            {problems[index] && <FieldError className="basis-full">{problems[index]}</FieldError>}
          </li>
        ))}
      </ul>
      <div className="flex flex-wrap gap-2">
        <Button type="submit" size="sm" disabled={isPending}>
          {m.secret_paste_save({ count: secrets.length })}
        </Button>
        <Button type="button" size="sm" variant="outline" disabled={isPending} onClick={onKeep}>
          {m.secret_paste_keep()}
        </Button>
      </div>
      {error && <FieldError>{error}</FieldError>}
    </form>
  )
}

export function AttachSecretButton({ threadId, onAttached }: { threadId: string; onAttached: (name: string) => void }) {
  const [open, setOpen] = useState(false)
  return (
    <Popover open={open} onOpenChange={setOpen}>
      <Tooltip>
        <TooltipTrigger
          render={
            <PopoverTrigger
              render={
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  aria-label={m.secret_attach()}
                  className="shrink-0 rounded-full text-muted-foreground"
                />
              }
            />
          }
        >
          <KeyIcon aria-hidden className="size-4" />
        </TooltipTrigger>
        <TooltipContent>{m.secret_attach()}</TooltipContent>
      </Tooltip>
      <PopoverContent side="top" align="start" className="w-80">
        <AttachSecretForm
          threadId={threadId}
          onAttached={(name) => {
            startTransition(() => setOpen(false))
            onAttached(name)
          }}
        />
      </PopoverContent>
    </Popover>
  )
}

function AttachSecretForm({ threadId, onAttached }: { threadId: string; onAttached: (name: string) => void }) {
  const nameId = useId()
  const valueId = useId()
  const [name, setName] = useState("")
  const [value, setValue] = useState("")
  const problem = name === "" ? null : nameProblem(name, [])
  const [error, save, isPending] = useActionState(async () => {
    try {
      await callPromise("secrets.attach", { threadId, name, value: value.trim() })
      onAttached(name)
      return null
    } catch (cause) {
      return errorMessage(cause)
    }
  }, null)

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (name !== "" && problem === null && value.trim() !== "") startTransition(save)
  }

  return (
    <form onSubmit={onSubmit} className="flex flex-col gap-2.5">
      <PopoverTitle>{m.secret_attach()}</PopoverTitle>
      <label htmlFor={nameId} className="flex flex-col gap-1 text-xs text-muted-foreground">
        {m.secret_attach_name()}
        <Input
          id={nameId}
          value={name}
          aria-invalid={problem !== null}
          onChange={(event) => setName(event.target.value)}
          placeholder="STRIPE_API_KEY"
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
        />
      </label>
      {problem && <FieldError>{problem}</FieldError>}
      <label htmlFor={valueId} className="flex flex-col gap-1 text-xs text-muted-foreground">
        {m.secret_attach_value()}
        <Input
          id={valueId}
          type="password"
          value={value}
          onChange={(event) => setValue(event.target.value)}
          autoComplete="off"
          spellCheck={false}
          className="font-mono"
        />
      </label>
      <p className="text-xs text-muted-foreground">{m.secret_request_hint()}</p>
      <Button
        type="submit"
        size="sm"
        className="self-end"
        disabled={isPending || name === "" || problem !== null || value.trim() === ""}
      >
        {m.secret_attach_save()}
      </Button>
      {error && <FieldError>{error}</FieldError>}
    </form>
  )
}
