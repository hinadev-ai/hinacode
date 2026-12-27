import { type KeyboardEvent, startTransition, useActionState, useState } from "react"
import type { ApprovalRequest, ServiceToolCall, SessionScope, UserApprovalDecision } from "../../shared/agent.ts"
import { callPromise } from "../lib/rpc.ts"
import { m } from "../paraglide/messages.js"
import { Button } from "./ui/button.tsx"
import { FieldError } from "./ui/field.tsx"
import { Input } from "./ui/input.tsx"
import { errorMessage } from "../lib/errorMessage.ts"
import { ShieldIcon } from "@hinacode/icons"

export function ApprovalCard({ request, providerLabel }: { request: ApprovalRequest; providerLabel: string }) {
  const [note, setNote] = useState("")
  const [error, respond, isPending] = useActionState(async (_: string | null, decision: UserApprovalDecision) => {
    const trimmed = note.trim()
    const payload =
      trimmed !== "" ? { requestId: request.id, decision, note: trimmed } : { requestId: request.id, decision }
    try {
      await callPromise("approvals.respond", payload)
      return null
    } catch (cause) {
      return errorMessage(cause)
    }
  }, null)
  const choose = (decision: UserApprovalDecision) => () => startTransition(() => respond(decision))

  const onNoteKeyDown = (event: KeyboardEvent<HTMLInputElement>) => {
    if (event.key !== "Enter" || event.nativeEvent.isComposing || note.trim() === "") return
    event.preventDefault()
    choose("deny")()
  }

  return (
    <section
      aria-labelledby={`approval-${request.id}`}
      className="mx-auto mb-2 flex w-full max-w-3xl flex-col gap-2 rounded-xl border border-attention/40 bg-attention/5 p-3 transition-[opacity,translate] duration-200 ease-out starting:opacity-0 motion-safe:starting:translate-y-1"
    >
      <h2 id={`approval-${request.id}`} className="flex items-center gap-2 text-sm font-semibold">
        <ShieldIcon aria-hidden className="size-4 text-attention" />
        {m.approval_title({ provider: providerLabel })}
      </h2>
      <p className="text-sm wrap-anywhere">
        {request.serviceTool ? m.approval_service_title(request.serviceTool) : request.title}
      </p>
      <pre className="max-h-40 scrollbar-gutter-stable overflow-auto rounded-sm border border-border bg-muted/50 p-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
        {request.detail}
      </pre>
      {request.serviceTool && <ServiceToolNote call={request.serviceTool} />}
      {request.sessionScope && <SessionScopeNote scope={request.sessionScope} />}
      <Input
        aria-label={m.approval_note_label()}
        placeholder={m.approval_note_placeholder()}
        value={note}
        onChange={(event) => setNote(event.target.value)}
        onKeyDown={onNoteKeyDown}
        disabled={isPending}
        autoComplete="off"
      />
      <div className="flex flex-wrap gap-2">
        <Button size="sm" disabled={isPending} onClick={choose("allow")}>
          {m.approval_allow()}
        </Button>
        {request.allowForSession !== false && (
          <Button size="sm" variant="outline" disabled={isPending} onClick={choose("allow_for_session")}>
            {m.approval_allow_session()}
          </Button>
        )}
        {request.serviceTool && (
          <Button size="sm" variant="outline" disabled={isPending} onClick={choose("allow_always")}>
            {m.approval_allow_always()}
          </Button>
        )}
        <Button size="sm" variant="destructive" disabled={isPending} onClick={choose("deny")}>
          {m.approval_deny()}
        </Button>
      </div>
      {error && <FieldError>{error}</FieldError>}
    </section>
  )
}

function ServiceToolNote({ call: { service, readOnly } }: { call: ServiceToolCall }) {
  return (
    <p className="text-xs text-pretty text-muted-foreground">
      {readOnly ? m.approval_service_read_only({ service }) : m.approval_service_writes({ service })}{" "}
      {m.approval_service_always_hint()}
    </p>
  )
}

function SessionScopeNote({ scope }: { scope: SessionScope }) {
  if (scope.kind === "tool") {
    return <p className="text-xs text-attention">{m.approval_scope_tool({ tool: scope.tool })}</p>
  }
  const label = {
    command: m.approval_scope_command(),
    path: m.approval_scope_path({ tool: scope.tool }),
    domain: m.approval_scope_domain({ tool: scope.tool }),
  }[scope.kind]
  return (
    <p className="text-xs text-muted-foreground">
      {label} <code className="font-mono wrap-anywhere text-foreground">{scope.value}</code>
    </p>
  )
}
