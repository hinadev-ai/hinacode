import { useAtomValue } from "@effect/atom-react"
import { ChevronRightIcon, ToolsIcon } from "@hinacode/icons"
import { AsyncResult } from "effect/reactivity"
import { useActionState, useId, useState } from "react"
import type { RpcMethod, RpcRequest } from "../../../shared/contract.ts"
import type { RemoteService, RemoteServiceTool } from "../../../shared/domain.ts"
import { showHidden } from "../../../shared/hiddenCharacters.ts"
import { errorMessage, serviceProblemMessage } from "../../lib/errorMessage.ts"
import { callPromise, secretStorageAtom, servicesAtom } from "../../lib/rpc.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "../ui/collapsible.tsx"
import { Field, FieldDescription, FieldError, FieldLabel } from "../ui/field.tsx"
import { Input } from "../ui/input.tsx"
import { PlaintextWarning } from "./PlaintextWarning.tsx"
import { SettingsGroup, SettingsSection, settingsGroupClass } from "./SettingsSection.tsx"

const disclosureClass =
  "group flex items-center gap-1 self-start rounded-sm text-xs font-medium text-muted-foreground outline-none hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
const disclosureIconClass = "size-3.5 group-data-panel-open:rotate-90 motion-safe:transition-transform"

function useServiceAction() {
  const [error, setError] = useState<string | null>(null)
  const run =
    <M extends Extract<RpcMethod, `services.${string}`>>(method: M, input: RpcRequest<M>) =>
    async () => {
      setError(null)
      try {
        await callPromise(method, input)
      } catch (cause) {
        setError(errorMessage(cause))
      }
    }
  return { error, run }
}

export function ServicesSettings() {
  const services = useAtomValue(servicesAtom)
  const storage = useAtomValue(secretStorageAtom(null))

  return (
    <div className="flex flex-col gap-8">
      {AsyncResult.isSuccess(storage) && storage.value === "none" && <PlaintextWarning />}
      <AddService />
      {AsyncResult.builder(services)
        .onSuccess((list) => (
          <SettingsSection title={m.services_list_title()}>
            {list.length === 0 ? (
              <p className="text-sm text-muted-foreground">{m.services_empty()}</p>
            ) : (
              <ul className={settingsGroupClass}>
                {list.map((service) => (
                  <ServiceRow key={service.id} service={service} />
                ))}
              </ul>
            )}
          </SettingsSection>
        ))
        .onError((cause) => <FieldError>{errorMessage(cause)}</FieldError>)
        .orElse(() => null)}
    </div>
  )
}

function AddService() {
  const urlId = useId()
  const nameId = useId()
  const [url, setUrl] = useState("")
  const [name, setName] = useState("")
  const [error, add, isPending] = useActionState(async () => {
    try {
      await callPromise("services.add", { url, name })
      setUrl("")
      setName("")
      return null
    } catch (cause) {
      return errorMessage(cause)
    }
  }, null)

  return (
    <SettingsSection title={m.services_add_title()} description={m.services_add_hint()}>
      <SettingsGroup>
        <form action={add} className="flex flex-col gap-4">
          <Field>
            <FieldLabel htmlFor={urlId}>{m.services_url_label()}</FieldLabel>
            <Input
              id={urlId}
              value={url}
              onChange={(event) => setUrl(event.target.value)}
              placeholder="https://mcp.example.com/mcp"
              aria-invalid={error !== null}
              autoComplete="off"
              spellCheck={false}
              required
            />
          </Field>
          <Field>
            <FieldLabel htmlFor={nameId}>{m.services_name_label()}</FieldLabel>
            <Input
              id={nameId}
              value={name}
              onChange={(event) => setName(event.target.value)}
              maxLength={32}
              autoComplete="off"
            />
            <FieldDescription>{m.services_name_hint()}</FieldDescription>
          </Field>
          {error !== null && <FieldError>{error}</FieldError>}
          <Button type="submit" size="sm" disabled={isPending} className="self-start">
            {isPending ? m.services_adding() : m.services_add()}
          </Button>
        </form>
      </SettingsGroup>
    </SettingsSection>
  )
}

const statusText = ({ status, problem }: RemoteService) => {
  switch (status) {
    case "signedOut":
      return m.services_status_signed_out()
    case "signingIn":
      return m.services_status_signing_in()
    case "expired":
      return m.services_status_expired()
    case "ready":
      return problem === null ? m.services_status_ready() : m.services_status_problem()
  }
}

function ServiceRow({ service }: { readonly service: RemoteService }) {
  const { id, name, url, auth, status, problem, tools } = service
  const { error, run } = useServiceAction()

  return (
    <li className="flex flex-col gap-2">
      <div className="flex flex-wrap items-center gap-3">
        <span
          aria-hidden
          className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-muted text-muted-foreground"
        >
          <ToolsIcon className="size-4" />
        </span>
        <div className="flex min-w-0 flex-1 flex-col gap-0.5">
          <span className="truncate text-sm font-medium" title={name}>
            {name}
          </span>
          <span className="truncate text-xs text-muted-foreground" title={url}>
            {url}
          </span>
          <output className="text-xs text-muted-foreground">{statusText(service)}</output>
        </div>
        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {status === "signingIn" && (
            <Button variant="outline" size="sm" action={run("services.cancelSignIn", { id })}>
              {m.common_cancel()}
            </Button>
          )}
          {(status === "signedOut" || status === "expired") && (
            <Button size="sm" action={run("services.signIn", { id })}>
              {m.services_sign_in()}
            </Button>
          )}
          {status === "ready" && problem !== null && (
            <Button variant="outline" size="sm" action={run("services.check", { id })}>
              {m.services_check()}
            </Button>
          )}
          {auth === "oauth" && (status === "ready" || status === "expired") && (
            <Button variant="ghost" size="sm" action={run("services.signOut", { id })}>
              {m.services_sign_out()}
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            aria-label={m.services_remove_label({ name })}
            action={run("services.remove", { id })}
          >
            {m.services_remove()}
          </Button>
        </div>
      </div>
      {problem !== null && problem !== "needsSignIn" && <FieldError>{serviceProblemMessage(problem)}</FieldError>}
      {error !== null && <FieldError>{error}</FieldError>}
      {tools.length > 0 && (
        <Collapsible>
          <CollapsibleTrigger className={disclosureClass}>
            <ChevronRightIcon aria-hidden className={disclosureIconClass} />
            {m.services_tools({ count: tools.length })}
          </CollapsibleTrigger>
          <CollapsibleContent>
            <ul className="flex flex-col gap-3 ps-5 pt-3">
              {tools.map((tool) => (
                <ToolRow
                  key={tool.name}
                  tool={tool}
                  onAskAgain={run("services.askAgain", { id, tool: tool.name })}
                  onAccept={run("services.acceptReadOnly", { id, tool: tool.name, digest: tool.digest })}
                />
              ))}
            </ul>
          </CollapsibleContent>
        </Collapsible>
      )}
    </li>
  )
}

function ToolDetail({ caption, text }: { readonly caption: string; readonly text: string }) {
  return (
    <figure className="flex flex-col gap-1 pt-1">
      <figcaption className="text-xs text-muted-foreground">{caption}</figcaption>
      <pre className="rounded-sm border border-border bg-muted/50 p-2 font-mono text-xs wrap-anywhere whitespace-pre-wrap">
        {showHidden(text)}
      </pre>
    </figure>
  )
}

function ToolRow({
  tool: { name, description, inputSchema, inputSchemaCut, labels, readOnly, nowReadOnly, alwaysAllowed },
  onAskAgain,
  onAccept,
}: {
  readonly tool: RemoteServiceTool
  readonly onAskAgain: () => Promise<void>
  readonly onAccept: () => Promise<void>
}) {
  return (
    <li className="flex items-start gap-3">
      <Collapsible className="group/tool flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="font-mono text-xs wrap-anywhere">{name}</span>
        {description !== "" && (
          <span className="line-clamp-2 text-xs wrap-anywhere text-muted-foreground group-data-open/tool:line-clamp-none group-data-open/tool:whitespace-pre-wrap">
            {showHidden(description)}
          </span>
        )}
        <span className="text-xs text-muted-foreground">
          {alwaysAllowed
            ? m.services_tool_always()
            : nowReadOnly
              ? m.services_tool_now_read_only()
              : readOnly
                ? m.services_tool_read_only({ mode: m.access_supervised() })
                : m.services_tool_asks()}
        </span>
        <CollapsibleTrigger aria-label={m.services_tool_details_label({ name })} className={disclosureClass}>
          <ChevronRightIcon aria-hidden className={disclosureIconClass} />
          {m.services_tool_details()}
        </CollapsibleTrigger>
        <CollapsibleContent>
          {labels !== "" && <ToolDetail caption={m.services_tool_labels()} text={labels} />}
          <ToolDetail caption={m.services_tool_input()} text={inputSchema} />
          {inputSchemaCut && <p className="pt-1 text-xs text-muted-foreground">{m.services_tool_input_cut()}</p>}
        </CollapsibleContent>
      </Collapsible>
      {nowReadOnly && !alwaysAllowed && (
        <Button variant="outline" size="sm" aria-label={m.services_accept_read_only_label({ name })} action={onAccept}>
          {m.services_accept_read_only()}
        </Button>
      )}
      {(alwaysAllowed || readOnly) && (
        <Button variant="outline" size="sm" aria-label={m.services_ask_again_label({ name })} action={onAskAgain}>
          {m.services_ask_again()}
        </Button>
      )}
    </li>
  )
}
