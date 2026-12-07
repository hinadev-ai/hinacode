import { useAtomValue } from "@effect/atom-react"
import { AsyncResult } from "effect/reactivity"
import { createContext, use } from "react"
import type { PullRequestDetail } from "../../../shared/domain.ts"
import { codeHostOfUrl } from "../../../shared/codeHost.ts"
import { type EnvironmentId, gitHubAuthAtom } from "../../lib/rpc.ts"
import { usePullRequests } from "../../stores/pullRequests.ts"
import { usePullRequestView } from "../../stores/pullRequestViews.ts"

export interface PanelScope {
  readonly environment: EnvironmentId
  readonly threadId: string | null
}

export const PanelScopeContext = createContext<PanelScope>({ environment: null, threadId: null })

export const usePanelScope = () => use(PanelScopeContext)

export const useGitHubLogin = () => {
  const { environment } = usePanelScope()
  const auth = AsyncResult.getOrElse(useAtomValue(gitHubAuthAtom(environment)), () => null)
  return auth?.type === "signedIn" ? auth.login : null
}

export const useCanWrite = (url: string) => {
  const gitHubLogin = useGitHubLogin()
  return codeHostOfUrl(url) === "gitlab" || gitHubLogin !== null
}

export const useLoadedHead = (pullRequest: Pick<PullRequestDetail, "url" | "head">) => {
  const loaded = usePullRequestView(pullRequest.url, "loadedHead")
  return { head: loaded ?? pullRequest.head, stale: loaded !== null && loaded !== pullRequest.head }
}

export const useThreadLink = (url: string) => {
  const { threadId } = usePanelScope()
  return usePullRequests((state) =>
    threadId === null ? undefined : state.byThreadId[threadId]?.find((link) => link.url === url),
  )
}
