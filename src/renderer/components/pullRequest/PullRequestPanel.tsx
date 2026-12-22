import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { Cause } from "effect"
import { AsyncResult } from "effect/reactivity"
import { lazy, Suspense, useEffect, useState, useTransition } from "react"
import type { PullRequestDetail } from "../../../shared/domain.ts"
import { codeHostOfUrl } from "../../../shared/codeHost.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import type { PullRequestDetailTab } from "../../lib/pullRequestSurface.ts"
import { type EnvironmentId, pullRequestDetailAtom } from "../../lib/rpc.ts"
import { useSettings } from "../../lib/settings.ts"
import { m } from "../../paraglide/messages.js"
import {
  recordPullRequestMeta,
  updatePullRequestView,
  useDetailTab,
  usePullRequestView,
} from "../../stores/pullRequestViews.ts"
import { PullRequestMetadata } from "../PullRequestMetadata.tsx"
import { Button } from "../ui/button.tsx"
import { SkeletonList } from "../ui/skeleton.tsx"
import { Tabs, TabsList, TabsTrigger } from "../ui/tabs.tsx"
import { NumberLink, PullRequestHeader, UnlinkButton } from "./PullRequestHeader.tsx"
import { PullRequestSummary } from "./PullRequestSummary.tsx"
import { PullRequestTimeline } from "./PullRequestTimeline.tsx"
import { ReviewComposer } from "./ReviewComposer.tsx"
import { PanelScopeContext, useCanWrite, useLoadedHead, usePanelScope } from "./panelScope.ts"

const PullRequestCode = lazy(() =>
  import("../PullRequestCode.tsx").then((module) => ({ default: module.PullRequestCode })),
)

const detailTabLabel = {
  summary: m.pr_tab_summary,
  guide: m.pr_code_view_guide,
  timeline: m.pr_tab_timeline,
  code: m.pr_tab_code,
} satisfies Record<PullRequestDetailTab, () => string>

export function PullRequestPanel({
  url,
  environment,
  threadId,
}: {
  url: string
  environment: EnvironmentId
  threadId: string | null
}) {
  return (
    <PanelScopeContext value={{ environment, threadId }}>
      <PullRequestDetailView url={url} />
    </PanelScopeContext>
  )
}

function PullRequestDetailView({ url }: { url: string }) {
  const { environment } = usePanelScope()
  const detail = useAtomValue(pullRequestDetailAtom(environment, url))
  return AsyncResult.builder(detail)
    .onSuccess((pullRequest) => <PullRequestArticle pullRequest={pullRequest} />)
    .orElse(() => <PullRequestDetailFallback detail={detail} url={url} />)
}

function PullRequestArticle({ pullRequest }: { pullRequest: PullRequestDetail }) {
  const { url } = pullRequest
  const { environment, threadId } = usePanelScope()
  const guideEnabled = useSettings(environment).pullRequestGuide.enabled
  const reviewableInApp = codeHostOfUrl(url) !== "gitlab"
  const tabs: ReadonlyArray<PullRequestDetailTab> = [
    "summary",
    ...(reviewableInApp && guideEnabled ? (["guide"] as const) : []),
    "timeline",
    ...(reviewableInApp ? (["code"] as const) : []),
  ]
  const [chosenTab, setTab] = useDetailTab(url)
  const tab = tabs.includes(chosenTab) ? chosenTab : "summary"
  const { head, stale } = useRememberedHead(pullRequest)
  const [composing, setComposing] = useState(false)
  const [, startTransition] = useTransition()

  useEffect(() => {
    recordPullRequestMeta([[url, { status: pullRequest.status, title: pullRequest.title, checks: pullRequest.checks }]])
  }, [url, pullRequest.status, pullRequest.title, pullRequest.checks])

  return (
    <article aria-label={pullRequest.title} className="flex flex-col gap-4">
      <PullRequestHeader pullRequest={pullRequest} onFinishReview={() => startTransition(() => setComposing(true))} />
      {reviewableInApp && <PullRequestMetadata pullRequest={pullRequest} />}
      <NewCommitsBanner pullRequest={pullRequest} />
      <Tabs value={tab} changeAction={(value: PullRequestDetailTab) => setTab(value)}>
        <TabsList variant="line" aria-label={m.pr_view_label()} className="-ms-2 group-data-horizontal/tabs:h-7">
          {tabs.map((option) => (
            <TabsTrigger key={option} value={option} className="flex-none px-2 text-xs">
              {detailTabLabel[option]()}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      {tab === "summary" && <PullRequestSummary pullRequest={pullRequest} />}
      {tab === "timeline" && <PullRequestTimeline pullRequest={pullRequest} />}
      {(tab === "code" || tab === "guide") && !stale && (
        <Suspense>
          <PullRequestCode
            pullRequest={pullRequest}
            head={head}
            view={tab === "code" ? "files" : "guide"}
            environment={environment}
            threadId={threadId}
          />
        </Suspense>
      )}
      <ReviewComposer
        pullRequest={pullRequest}
        open={composing}
        onOpenChange={(next) => startTransition(() => setComposing(next))}
      />
    </article>
  )
}

const useRememberedHead = (pullRequest: PullRequestDetail) => {
  const remembered = usePullRequestView(pullRequest.url, "loadedHead") !== null
  useEffect(() => {
    if (!remembered) updatePullRequestView(pullRequest.url, { loadedHead: pullRequest.head })
  }, [remembered, pullRequest.url, pullRequest.head])
  return useLoadedHead(pullRequest)
}

function NewCommitsBanner({ pullRequest }: { pullRequest: PullRequestDetail }) {
  const { stale } = useLoadedHead(pullRequest)
  if (!stale) return null
  return (
    <output className="flex flex-wrap items-center gap-2 rounded-md border border-attention/30 bg-attention/10 p-2.5">
      <span className="min-w-0 flex-1 text-xs">{m.pr_new_commits()}</span>
      <Button
        variant="outline"
        size="xs"
        action={() => updatePullRequestView(pullRequest.url, { loadedHead: pullRequest.head })}
      >
        {m.pr_load_new_commits()}
      </Button>
    </output>
  )
}

function PullRequestDetailFallback({
  detail,
  url,
}: {
  detail: AsyncResult.AsyncResult<PullRequestDetail, unknown>
  url: string
}) {
  const { environment } = usePanelScope()
  const refresh = useAtomRefresh(pullRequestDetailAtom(environment, url))
  const signedIn = useCanWrite(url)
  if (!AsyncResult.isFailure(detail)) {
    return <SkeletonList label={m.pr_detail_loading()} rows={3} rowClassName="h-4" />
  }
  return (
    <div className="flex flex-col gap-1.5">
      <div className="flex items-center gap-2 text-xs">
        <NumberLink url={url} className="min-w-0 flex-1" />
        <UnlinkButton url={url} />
      </div>
      {signedIn && (
        <div role="alert" className="flex items-center gap-2">
          <p className="min-w-0 flex-1 text-xs wrap-anywhere text-destructive">
            {m.pr_detail_failed({ message: errorMessage(Cause.squash(detail.cause)) })}
          </p>
          <Button variant="outline" size="xs" onClick={refresh}>
            {m.common_retry()}
          </Button>
        </div>
      )}
    </div>
  )
}
