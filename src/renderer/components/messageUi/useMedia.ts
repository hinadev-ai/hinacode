import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { remoteHost, sourceKind } from "@hinacode/message-ui/source"
import { AsyncResult, Atom } from "effect/reactivity"
import { use, useState } from "react"
import { mediaUrl, remoteMediaUrl } from "../../../shared/channels.ts"
import type { MediaKind, MediaStatus } from "../../../shared/domain.ts"
import { useThreadEnvironment } from "../../lib/environments.ts"
import { MessageUiScope } from "../../lib/messageUi.ts"
import { resourceUrl } from "../../lib/resourceUrl.ts"
import { mediaStatusAtom } from "../../lib/rpc.ts"
import { inBrowser } from "../../lib/runtime.ts"
import { useSettings } from "../../lib/settings.ts"

const READY = Atom.make(AsyncResult.success({ status: "ready" as const, readable: true }))
const MISSING = { status: "missing" as const, readable: true }

export type MediaProblem = Exclude<MediaStatus, "ready"> | "tooLarge"

export type Media =
  | { readonly status: "ready"; readonly url: string }
  | { readonly status: "loading" }
  | { readonly status: "remote"; readonly host: string; readonly load: (() => void) | null }
  | { readonly status: MediaProblem }

export const useMedia = (
  source: string | undefined,
  kind: MediaKind,
): { readonly media: Media; readonly attempt: number; readonly retry: () => void } => {
  const threadId = use(MessageUiScope)?.threadId ?? ""
  const readsWhole = useThreadEnvironment(threadId) !== null || inBrowser()
  const loadsRemote = useSettings(null).experimental.messageUi
  const [allowed, setAllowed] = useState<string | null>(null)
  const [attempt, setAttempt] = useState(0)
  const from = source === undefined ? null : sourceKind(source)
  const atom = from === "file" ? mediaStatusAtom(threadId, source ?? "", kind) : READY
  const checked = useAtomValue(atom)
  const refresh = useAtomRefresh(atom)
  const retry = () => {
    refresh()
    setAttempt((count) => count + 1)
  }

  const mediaOf = (): Media => {
    if (source === undefined || from === null) return { status: "blocked" }
    if (from === "inline") return { status: "ready", url: source }
    if (from === "remote")
      return allowed === source
        ? { status: "ready", url: remoteMediaUrl(source) }
        : {
            status: "remote",
            host: remoteHost(source) ?? "",
            load: inBrowser() || !loadsRemote ? null : () => setAllowed(source),
          }
    if (AsyncResult.isInitial(checked)) return { status: "loading" }
    const { status, readable } = AsyncResult.getOrElse(checked, () => MISSING)
    if (status === "ready" && readsWhole && !readable) return { status: "tooLarge" }
    return status === "ready" ? { status, url: resourceUrl(mediaUrl(threadId, kind, source)) } : { status }
  }
  return { media: mediaOf(), attempt, retry }
}
