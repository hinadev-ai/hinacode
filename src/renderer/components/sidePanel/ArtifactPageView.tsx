import {
  CheckIcon,
  CodeIcon,
  CopyIcon,
  EyeIcon,
  FeedbackIcon,
  LaptopIcon,
  PhoneIcon,
  RefreshIcon,
  TabletIcon,
  WarningIcon,
} from "@hinacode/icons"
import { startTransition, useEffect, useRef, useState } from "react"
import { toast } from "sonner"
import type { Artifact } from "../../../shared/artifact.ts"
import { addArtifactProblem, artifactProblemMessage } from "../../../shared/artifactProblems.ts"
import { artifactUrl } from "../../../shared/channels.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { resourceUrl, servedSandbox } from "../../lib/resourceUrl.ts"
import { callPromise } from "../../lib/rpc.ts"
import { cn } from "../../lib/utils.ts"
import { observeVisibleAnimation } from "../../lib/visibleAnimation.ts"
import { m } from "../../paraglide/messages.js"
import { useDrafts } from "../../stores/drafts.ts"
import { CommentInput } from "../artifactComments/CommentInput.tsx"
import { CommentsPane } from "../artifactComments/CommentsPane.tsx"
import { loadedFeedback, useFeedback, useFeedbackActions } from "../artifactComments/feedback.ts"
import { Button } from "../ui/button.tsx"
import { Tabs, TabsContent, TabsList, TabsTrigger } from "../ui/tabs.tsx"
import { ArtifactCodeView, decodeDataUrlText, isTextArtifactFile } from "./ArtifactCodeView.tsx"
import { useArtifactData } from "./artifactDataBridge.ts"

type PageViewMode = "preview" | "code"
type ViewportPreset = "fit" | "tablet" | "mobile"

const NO_DETACHED: ReadonlySet<string> = new Set()

const VIEWPORT_WIDTHS: Record<Exclude<ViewportPreset, "fit">, string> = {
  mobile: "@lg:w-[390px] @lg:max-w-full",
  tablet: "@lg:w-[768px] @lg:max-w-full",
}

function CopyCodeButton({ artifact, activeFile }: { artifact: Artifact; activeFile: string }) {
  const [copiedKey, setCopiedKey] = useState<string | null>(null)
  const mounted = useRef(true)
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)

  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
      clearTimeout(timer.current)
    }
  }, [])

  const target = artifact.files.find((candidate) => candidate.path === activeFile) ?? artifact.files[0]
  const canCopy = target !== undefined && isTextArtifactFile(target)
  const currentKey = `${artifact.id}:${artifact.version}:${target?.path ?? ""}`
  const copied = copiedKey === currentKey

  const copy = async () => {
    if (target === undefined || !isTextArtifactFile(target)) return
    try {
      const { dataUrl } = await callPromise(
        "artifacts.file",
        { id: artifact.id, path: target.path },
        { environment: artifact.environmentId },
      )
      await navigator.clipboard.writeText(decodeDataUrlText(dataUrl))
      if (!mounted.current) return
      setCopiedKey(currentKey)
      clearTimeout(timer.current)
      timer.current = setTimeout(() => {
        if (mounted.current) setCopiedKey(null)
      }, 1800)
      toast(m.common_copied())
    } catch (cause) {
      toast.error(m.artifacts_code_failed({ path: target.path, message: errorMessage(cause) }))
    }
  }

  return (
    <Button
      variant="ghost"
      size="xs"
      disabled={!canCopy}
      aria-label={copied ? m.artifacts_copied_code() : m.artifacts_copy_code()}
      title={copied ? m.artifacts_copied_code() : m.artifacts_copy_code()}
      action={copy}
    >
      <span className="relative flex size-3.5 items-center justify-center">
        <CopyIcon
          aria-hidden
          className={cn(
            "absolute size-3.5 transition-[opacity,scale,filter] duration-200 ease-swap motion-reduce:transition-none",
            copied ? "scale-50 opacity-0 blur-[2px]" : "scale-100 opacity-100 blur-none",
          )}
        />
        <CheckIcon
          aria-hidden
          className={cn(
            "absolute size-3.5 text-success transition-[opacity,scale,filter] duration-200 ease-swap motion-reduce:transition-none",
            copied ? "scale-100 opacity-100 blur-none" : "scale-50 opacity-0 blur-[2px]",
          )}
        />
      </span>
      <span className="hidden @sm:inline">{copied ? m.artifacts_copied_code() : m.artifacts_copy_code()}</span>
    </Button>
  )
}

function ArtifactIframeStage({
  artifact,
  theme,
  viewport,
  reloadNonce,
  onProblem,
}: {
  artifact: Artifact
  theme: string
  viewport: ViewportPreset
  reloadNonce: number
  onProblem: (message: string) => void
}) {
  const frame = useRef<HTMLIFrameElement>(null)
  const [loaded, setLoaded] = useState(false)
  useArtifactData(frame, artifact)

  useEffect(() => {
    const listener = (event: MessageEvent) => {
      if (event.source === null || event.source !== frame.current?.contentWindow) return
      const message = artifactProblemMessage(event.data)
      if (message !== undefined) onProblem(message)
    }
    window.addEventListener("message", listener)
    return () => window.removeEventListener("message", listener)
  }, [onProblem])

  const src = resourceUrl(
    `${artifactUrl(artifact.id, artifact.entry)}?v=${artifact.version}&theme=${encodeURIComponent(theme)}${
      reloadNonce > 0 ? `&r=${reloadNonce}` : ""
    }`,
  )

  return (
    <div
      className={cn(
        "relative flex min-h-0 flex-1 flex-col",
        viewport !== "fit" && "scrollbar-gutter-both @lg:items-center @lg:overflow-auto @lg:bg-muted/40",
      )}
    >
      {!loaded && (
        <output
          ref={observeVisibleAnimation}
          aria-label={m.artifacts_page_loading()}
          className="pointer-events-none artifact-load-bar absolute inset-x-0 top-0 z-10 h-0.5 animate-reveal"
        />
      )}
      <iframe
        ref={frame}
        src={src}
        title={artifact.title}
        sandbox={servedSandbox()}
        referrerPolicy="no-referrer"
        onLoad={() => setLoaded(true)}
        className={cn(
          "min-h-0 w-full flex-1 border-0 bg-background",
          viewport !== "fit" &&
            cn(VIEWPORT_WIDTHS[viewport], "@lg:my-4 @lg:rounded-xl @lg:border @lg:border-border @lg:shadow-sm"),
        )}
      />
    </div>
  )
}

function ArtifactProblems({
  threadId,
  artifact,
  problems,
  onClear,
}: {
  threadId: string
  artifact: Artifact
  problems: ReadonlyArray<string>
  onClear: () => void
}) {
  const askToFix = () => {
    const { byThreadId, setText } = useDrafts.getState()
    const draft = byThreadId[threadId]?.text ?? ""
    const prompt = m.artifacts_fix_prompt({
      title: artifact.title,
      id: artifact.id,
      problems: problems.map((problem) => `- ${problem}`).join("\n"),
    })
    setText(threadId, draft.trim() === "" ? prompt : `${draft.trimEnd()}\n\n${prompt}`)
  }
  return (
    <section
      aria-label={m.artifacts_problems({ count: problems.length })}
      className="flex max-h-40 shrink-0 flex-col gap-2 border-t border-border bg-destructive/4 p-3"
    >
      <div className="flex items-center gap-2">
        <WarningIcon aria-hidden className="size-4 shrink-0 text-destructive" />
        <h3 className="min-w-0 flex-1 truncate text-xs font-medium">
          {m.artifacts_problems({ count: problems.length })}
        </h3>
        <Button variant="ghost" size="xs" action={onClear}>
          {m.artifacts_problems_clear()}
        </Button>
        <Button variant="outline" size="xs" action={askToFix}>
          {m.artifacts_ask_to_fix()}
        </Button>
      </div>
      <ul className="min-h-0 scrollbar-gutter-stable overflow-y-auto font-mono text-xs text-muted-foreground">
        {problems.map((problem) => (
          <li key={problem} className="wrap-anywhere">
            {problem}
          </li>
        ))}
      </ul>
    </section>
  )
}

export function ArtifactPageView({
  threadId,
  artifact,
  theme,
}: {
  threadId: string
  artifact: Artifact
  theme: string
}) {
  const [mode, setMode] = useState<PageViewMode>("preview")
  const [viewport, setViewport] = useState<ViewportPreset>("fit")
  const [activeFile, setActiveFile] = useState<string | null>(null)
  const [reloadNonce, setReloadNonce] = useState(0)
  const [problemState, setProblemState] = useState<{
    readonly version: number
    readonly items: ReadonlyArray<string>
  }>({ version: artifact.version, items: [] })
  const [comments, setComments] = useState<{ readonly open: boolean; readonly focused: string | null }>({
    open: false,
    focused: null,
  })

  const feedback = useFeedback(artifact)
  const actions = useFeedbackActions(artifact)
  const openCount = loadedFeedback(feedback).comments.filter((comment) => !comment.resolved).length

  const selectedFile =
    activeFile !== null && artifact.files.some((file) => file.path === activeFile) ? activeFile : artifact.entry
  const problems = problemState.version === artifact.version ? problemState.items : []

  const reload = () => {
    startTransition(() => {
      setProblemState({ version: artifact.version, items: [] })
      setReloadNonce((count) => count + 1)
    })
  }

  const askAgent = () => {
    const { byThreadId, setText } = useDrafts.getState()
    const draft = byThreadId[threadId]?.text ?? ""
    const prompt = m.artifacts_ask_page_prompt({ title: artifact.title, id: artifact.id, version: artifact.version })
    setText(threadId, draft.trim() === "" ? prompt : `${draft.trimEnd()}\n\n${prompt}`)
  }

  return (
    <Tabs
      value={mode}
      onValueChange={(next) => {
        if (next === "preview" || next === "code") startTransition(() => setMode(next))
      }}
      className="@container flex min-h-0 flex-1 flex-col gap-0"
    >
      <div className="flex h-9 shrink-0 items-center gap-1.5 border-b border-border px-2.5">
        <TabsList aria-label={m.artifacts_mode_label()} className="h-7">
          <TabsTrigger value="preview" className="px-2 text-xs">
            <EyeIcon aria-hidden className="size-3.5" />
            {m.artifacts_mode_preview()}
          </TabsTrigger>
          <TabsTrigger value="code" className="px-2 text-xs">
            <CodeIcon aria-hidden className="size-3.5" />
            {m.artifacts_mode_code()}
          </TabsTrigger>
        </TabsList>

        <span className="flex-1" />

        {mode === "preview" && (
          <fieldset
            aria-label={m.artifacts_viewport_label()}
            className="hidden items-center gap-0.5 rounded-md border border-border p-0.5 @lg:flex"
          >
            {(
              [
                ["fit", m.artifacts_viewport_fit(), LaptopIcon],
                ["tablet", m.artifacts_viewport_tablet(), TabletIcon],
                ["mobile", m.artifacts_viewport_mobile(), PhoneIcon],
              ] as const
            ).map(([preset, label, Icon]) => (
              <Button
                key={preset}
                variant="ghost"
                size="icon-xs"
                aria-label={label}
                title={label}
                aria-pressed={viewport === preset}
                className="size-6 aria-pressed:bg-muted aria-pressed:text-foreground"
                action={() => setViewport(preset)}
              >
                <Icon aria-hidden className="size-3.5" />
              </Button>
            ))}
          </fieldset>
        )}

        <CopyCodeButton artifact={artifact} activeFile={mode === "code" ? selectedFile : artifact.entry} />

        {mode === "preview" && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.artifacts_reload()}
            title={m.artifacts_reload()}
            action={reload}
          >
            <RefreshIcon aria-hidden />
          </Button>
        )}
      </div>

      <div className="flex min-h-0 flex-1">
        <div className={cn("flex min-h-0 min-w-0 flex-1 flex-col", comments.open && "@max-2xl:hidden")}>
          <TabsContent value="preview" className="flex min-h-0 min-w-0 flex-1 flex-col">
            <ArtifactIframeStage
              key={`${artifact.id}:${artifact.version}:${theme}:${reloadNonce}`}
              artifact={artifact}
              theme={theme}
              viewport={viewport}
              reloadNonce={reloadNonce}
              onProblem={(message) =>
                startTransition(() =>
                  setProblemState((current) => ({
                    version: artifact.version,
                    items: addArtifactProblem(current.version === artifact.version ? current.items : [], message),
                  })),
                )
              }
            />
            {problems.length > 0 && (
              <ArtifactProblems
                threadId={threadId}
                artifact={artifact}
                problems={problems}
                onClear={() => startTransition(() => setProblemState({ version: artifact.version, items: [] }))}
              />
            )}
          </TabsContent>
          <TabsContent value="code" className="flex min-h-0 min-w-0 flex-1 flex-col">
            <ArtifactCodeView
              artifact={artifact}
              activeFile={selectedFile}
              onSelectFile={(path) => startTransition(() => setActiveFile(path))}
            />
          </TabsContent>
        </div>

        {comments.open && (
          <CommentsPane
            threadId={artifact.threadId ?? threadId}
            feedback={feedback}
            actions={actions}
            detached={NO_DETACHED}
            focused={comments.focused}
            onShowAnchor={() => startTransition(() => setMode("preview"))}
            onClose={() => startTransition(() => setComments({ open: false, focused: null }))}
            footer={
              <CommentInput
                threadId={artifact.threadId ?? threadId}
                label={m.comments_new()}
                placeholder={m.comments_new_placeholder()}
                onSend={(body) => actions.comment({ body, anchor: { kind: "artifact" } })}
              />
            }
          />
        )}
      </div>

      <div className="flex shrink-0 items-center gap-2 border-t border-border px-3 py-1.5">
        <p className="min-w-0 flex-1 truncate font-mono text-2xs text-muted-foreground">
          {artifact.files.length > 1
            ? `${artifact.entry} · ${m.artifacts_file_count({ count: artifact.files.length })}`
            : artifact.entry}
        </p>
        <Button
          variant="ghost"
          size="xs"
          aria-pressed={comments.open}
          className="aria-pressed:bg-muted"
          action={() => setComments({ open: !comments.open, focused: null })}
        >
          <FeedbackIcon aria-hidden />
          {m.comments_title()}
          {openCount > 0 && <span className="text-muted-foreground tabular-nums">{openCount}</span>}
        </Button>
        <Button variant="outline" size="xs" action={askAgent}>
          {m.artifacts_ask_agent()}
        </Button>
      </div>
    </Tabs>
  )
}
