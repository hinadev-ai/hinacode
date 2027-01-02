import { useAtomSet, useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { toast } from "sonner"
import type { Opener, OpenTarget, Thread } from "../../shared/domain.ts"
import { useThreadEnvironment } from "../lib/environments.ts"
import { errorMessage, toastError } from "../lib/errorMessage.ts"
import { callPromise, openersAtom, updateClientSettingsAtom } from "../lib/rpc.ts"
import { inBrowser } from "../lib/runtime.ts"
import { useClientSettings } from "../lib/settings.ts"
import { useThreadRoot } from "../lib/threadRoot.ts"
import { m } from "../paraglide/messages.js"
import { Button } from "./ui/button.tsx"
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuSub,
  DropdownMenuSubContent,
  DropdownMenuSubTrigger,
  DropdownMenuTrigger,
} from "./ui/dropdown-menu.tsx"
import { ChevronDownIcon, ExternalIcon, FolderOpenIcon } from "@hinacode/icons"

const useOpeners = ({ kind, environmentId }: OpenTarget) =>
  AsyncResult.getOrElse(useAtomValue(openersAtom), (): ReadonlyArray<Opener> => []).filter(
    (opener) => (kind === "folder" || opener.opensFiles) && (environmentId === null || opener.opensRemote),
  )

const openWith = async (target: OpenTarget, opener: Opener) => {
  try {
    await callPromise("shell.openWith", { ...target, opener: opener.id })
    return true
  } catch (cause) {
    toast.error(m.open_with_failed({ app: opener.name, message: errorMessage(cause) }))
    return false
  }
}

function OpenerIcon({ opener }: { opener: Opener }) {
  return opener.icon ? (
    <img src={opener.icon} alt="" aria-hidden className="size-4 shrink-0" />
  ) : (
    <ExternalIcon aria-hidden />
  )
}

function OpenerItems({ target }: { target: OpenTarget }) {
  const openers = useOpeners(target)
  const save = useAtomSet(updateClientSettingsAtom, { mode: "promise" })
  const pick = async (opener: Opener) => {
    if (await openWith(target, opener)) await save({ openWith: opener.id })
  }
  return (
    <>
      {openers.map((opener) => (
        <DropdownMenuItem key={opener.id} onClick={() => void pick(opener).catch(toastError)}>
          <OpenerIcon opener={opener} />
          {opener.name}
        </DropdownMenuItem>
      ))}
      {target.environmentId === null && (
        <>
          {openers.length > 0 && <DropdownMenuSeparator />}
          <DropdownMenuItem onClick={() => void callPromise("shell.reveal", { path: target.path })}>
            <FolderOpenIcon aria-hidden />
            {m.panel_reveal()}
          </DropdownMenuItem>
        </>
      )}
    </>
  )
}

const useCanOpen = (target: OpenTarget) => {
  const openers = useOpeners(target)
  return !inBrowser() && (target.environmentId === null || openers.length > 0)
}

export function OpenWithSubmenu({ target }: { target: OpenTarget }) {
  if (!useCanOpen(target)) return null
  return (
    <DropdownMenuSub>
      <DropdownMenuSubTrigger>
        <ExternalIcon aria-hidden />
        {m.open_with()}
      </DropdownMenuSubTrigger>
      <DropdownMenuSubContent>
        <OpenerItems target={target} />
      </DropdownMenuSubContent>
    </DropdownMenuSub>
  )
}

export function ThreadOpenWith({ thread }: { thread: Thread }) {
  const root = useThreadRoot(thread)
  const environmentId = useThreadEnvironment(thread.id)
  if (root === undefined) return null
  return <OpenWithButton target={{ path: root.path, kind: "folder", environmentId }} />
}

function OpenWithButton({ target }: { target: OpenTarget }) {
  const openers = useOpeners(target)
  const canOpen = useCanOpen(target)
  const settings = useClientSettings()
  const preferred = openers.find((opener) => opener.id === settings.openWith) ?? openers[0]
  if (!canOpen) return null

  return (
    <div className="flex shrink-0 items-center">
      {preferred && (
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={m.open_in({ app: preferred.name })}
          title={m.open_in({ app: preferred.name })}
          action={async () => void (await openWith(target, preferred))}
        >
          <OpenerIcon opener={preferred} />
        </Button>
      )}
      <DropdownMenu>
        <DropdownMenuTrigger
          render={
            <Button
              variant="ghost"
              size={preferred ? "icon-xs" : "icon-sm"}
              aria-label={m.open_with()}
              title={m.open_with()}
            />
          }
        >
          {preferred ? <ChevronDownIcon aria-hidden /> : <ExternalIcon aria-hidden />}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48">
          <OpenerItems target={target} />
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
  )
}
