import { useAtomValue } from "@effect/atom-react"
import { FeedbackIcon } from "@hinacode/icons"
import { AsyncResult, Atom } from "effect/reactivity"
import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  startTransition,
  useEffect,
  useRef,
  useState,
  useTransition,
} from "react"
import { toast } from "sonner"
import type { Artifact, ArtifactComment, WhiteboardContent } from "../../../shared/artifact.ts"
import { useTheme } from "../../lib/appearance.ts"
import { readAsDataUrl } from "../../lib/dataUrl.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { saveBeforeLeaving } from "../../lib/pendingSaves.ts"
import { call, callPromise, type EnvironmentId, familyOf, onPushEvent } from "../../lib/rpc.ts"
import { useClientSettings } from "../../lib/settings.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { CommentsPane } from "../artifactComments/CommentsPane.tsx"
import { loadedFeedback, useFeedback, useFeedbackActions } from "../artifactComments/feedback.ts"
import { Button } from "../ui/button.tsx"
import { Textarea } from "../ui/textarea.tsx"
import { exportToPngBlob } from "./engine/export.ts"
import { WhiteboardController } from "./engine/store.ts"
import type { WhiteboardApi } from "./engine/types.ts"
import { WhiteboardCanvasStage } from "./WhiteboardCanvasStage.tsx"
import { anchorIds, elementsWithLabels } from "./whiteboardScene.ts"
import { createWhiteboardSync, type SaveStatus, type WhiteboardSync } from "./whiteboardSync.ts"

const whiteboardAtom = familyOf((environment: EnvironmentId, id: string) =>
  Atom.make(call("artifacts.readWhiteboard", { id }, { environment })),
)

let activeWhiteboardApi: WhiteboardApi | null = null

export const currentWhiteboardApi = () => activeWhiteboardApi

const loadFailed = (message: string) => (
  <p role="alert" className="p-4 text-xs wrap-anywhere text-destructive">
    {m.whiteboard_load_failed({ message })}
  </p>
)

export function WhiteboardView({ threadId, artifact }: { threadId: string; artifact: Artifact }) {
  const content = useAtomValue(whiteboardAtom(artifact.environmentId ?? null, artifact.id))
  return AsyncResult.builder(content)
    .onInitial(() => <p className="animate-reveal p-4 text-xs text-muted-foreground">{m.whiteboard_loading()}</p>)
    .onSuccess((loaded) => <WhiteboardCanvas threadId={threadId} artifact={artifact} loaded={loaded} />)
    .onError((error) => loadFailed(errorMessage(error)))
    .orElse(() => loadFailed(""))
}

const stopHandled = (event: KeyboardEvent) => {
  if (event.defaultPrevented) event.stopPropagation()
}

const keepHandledKeys = (element: HTMLDivElement | null) => {
  element?.addEventListener("keydown", stopHandled)
  return () => element?.removeEventListener("keydown", stopHandled)
}

const selectAndScrollTo = (api: WhiteboardApi, ids: ReadonlyArray<string>) => {
  const wanted = new Set(ids)
  const targets = api.getSceneElements().filter((element) => wanted.has(element.id))
  if (targets.length === 0) return
  api.updateScene({
    appState: { selectedElementIds: Object.fromEntries(targets.map((element) => [element.id, true as const])) },
    recordHistory: false,
  })
  api.scrollToContent(targets, { fitToViewport: true, viewportZoomFactor: 0.6, maxZoom: 1, animate: true })
}

const sameIds = (left: ReadonlyArray<string>, right: ReadonlyArray<string>) =>
  left.length === right.length && left.every((id, index) => id === right[index])

function WhiteboardCanvas({
  threadId,
  artifact,
  loaded,
}: {
  threadId: string
  artifact: Artifact
  loaded: WhiteboardContent
}) {
  const [status, setStatus] = useState<SaveStatus>({ type: "saved" })
  const [selection, setSelection] = useState<ReadonlyArray<string>>([])
  const [comments, setComments] = useState<{ open: boolean; focused: string | null }>({ open: false, focused: null })
  const canvasColumn = useRef<HTMLDivElement>(null)
  const fittedRef = useRef(false)
  const elementsToShow = useRef<ReadonlyArray<string> | null>(null)
  const feedback = useFeedback(artifact)
  const actions = useFeedbackActions(artifact)
  const openCount = loadedFeedback(feedback).comments.filter((comment) => !comment.resolved).length
  const { scheme } = useTheme(useClientSettings().appearance.theme)

  const [session] = useState(() => {
    const sync = createWhiteboardSync({
      id: artifact.id,
      environment: artifact.environmentId ?? null,
      loaded,
      onStatus: setStatus,
    })
    const controller = new WhiteboardController({
      elements: sync.initial.elements,
      files: sync.initial.files,
      theme: scheme,
    })
    const api = controller.getApi()
    return { sync, controller, api }
  })

  useEffect(() => {
    const { sync, controller, api } = session
    activeWhiteboardApi = api
    const fitIfReady = (elements: ReturnType<WhiteboardApi["getSceneElementsIncludingDeleted"]>, width: number) => {
      if (!fittedRef.current && width > 0) {
        fittedRef.current = true
        api.scrollToContent(elements, {
          fitToViewport: true,
          viewportZoomFactor: 0.9,
          maxZoom: 1,
          animate: false,
        })
      }
    }
    controller.setChangeHandler((elements, appState, files) => {
      fitIfReady(elements, appState.width)
      const shown = elementsToShow.current
      if (shown !== null && appState.width > 0) {
        elementsToShow.current = null
        selectAndScrollTo(api, shown)
      }
      sync.changed(elements, appState, files)
      const selected = Object.keys(appState.selectedElementIds)
      setSelection((current) => (sameIds(current, selected) ? current : selected))
    })
    sync.open()
    sync.attach(api)
    fitIfReady(api.getSceneElementsIncludingDeleted(), api.getAppState().width)
    const stop = onPushEvent("artifact.updated", (event) => {
      if (event.artifact.id === artifact.id) sync.published(event.artifact.revision)
    })
    const stopSaving = saveBeforeLeaving(sync.save)
    return () => {
      stop()
      stopSaving()
      sync.close()
      controller.destroy()
      if (activeWhiteboardApi === api) activeWhiteboardApi = null
    }
  }, [artifact.id, session])

  const showElements = (comment: ArtifactComment) => {
    if (comment.anchor.kind !== "elements") return
    if (canvasColumn.current?.checkVisibility() === true) return selectAndScrollTo(session.api, comment.anchor.ids)
    elementsToShow.current = comment.anchor.ids
    startTransition(() => setComments({ open: false, focused: null }))
  }

  return (
    <div className="@container flex min-h-0 flex-1 flex-col">
      <div className="flex min-h-0 flex-1">
        <div
          ref={(element) => {
            canvasColumn.current = element
            return keepHandledKeys(element)
          }}
          className={cn("relative min-h-0 min-w-0 flex-1", comments.open && "@max-2xl:hidden")}
        >
          <div data-whiteboard className="absolute inset-0 bg-background">
            <WhiteboardCanvasStage title={artifact.title} controller={session.controller} theme={scheme} />
          </div>
        </div>
        {comments.open && (
          <CommentsPane
            threadId={artifact.threadId ?? threadId}
            feedback={feedback}
            actions={actions}
            detached={NO_DETACHED}
            focused={comments.focused}
            onShowAnchor={showElements}
            onClose={() => startTransition(() => setComments({ open: false, focused: null }))}
          />
        )}
      </div>
      <WhiteboardFooter
        comments={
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
        }
        threadId={threadId}
        artifact={artifact}
        status={status}
        sync={session.sync}
        api={selection.length === 0 ? null : session.api}
      />
    </div>
  )
}

const statusText = (status: SaveStatus) => {
  switch (status.type) {
    case "saved":
      return m.documents_saved()
    case "dirty":
    case "saving":
    case "conflict":
      return m.documents_saving()
    case "failed":
      return m.documents_save_failed({ message: status.message })
  }
}

const askAboutSelection = async ({
  threadId,
  artifact,
  sync,
  api,
  body,
}: {
  threadId: string
  artifact: Artifact
  sync: WhiteboardSync
  api: WhiteboardApi
  body: string
}) => {
  const elements = api.getSceneElementsIncludingDeleted()
  const ids = anchorIds(Object.keys(api.getAppState().selectedElementIds), elements)
  if (ids.length === 0) return
  if ((await sync.save()) === null) throw new Error(m.documents_not_saved())
  const image = await exportToPngBlob({
    elements: elementsWithLabels(ids, elements),
    files: api.getFiles(),
    darkMode: api.getAppState().theme === "dark",
    padding: 16,
    exportBackground: true,
    scale: 2,
  })
  const attachment = await callPromise("attachments.stage", {
    threadId: artifact.threadId ?? threadId,
    source: {
      dataUrl: await readAsDataUrl(new File([image], "selection.png", { type: "image/png" })),
      name: `${artifact.title}.png`,
    },
  })
  await callPromise(
    "artifacts.comment",
    { id: artifact.id, anchor: { kind: "elements", ids }, body, attachments: [attachment] },
    { environment: artifact.environmentId },
  )
}

const focusOnMount = (element: HTMLTextAreaElement | null) => element?.focus()

const NO_DETACHED: ReadonlySet<string> = new Set()

function WhiteboardFooter({
  threadId,
  artifact,
  status,
  sync,
  api,
  comments,
}: {
  threadId: string
  artifact: Artifact
  status: SaveStatus
  sync: WhiteboardSync
  api: WhiteboardApi | null
  comments: ReactNode
}) {
  const [asking, setAsking] = useState(false)
  const [body, setBody] = useState("")
  const [sending, startSending] = useTransition()
  const text = body.trim()

  const send = async () => {
    if (text === "" || api === null) return
    try {
      await askAboutSelection({ threadId, artifact, sync, api, body: text })
      setAsking(false)
      setBody("")
    } catch (cause) {
      toast.error(m.whiteboard_ask_failed({ message: errorMessage(cause) }))
    }
  }

  const onKeyDown = (event: ReactKeyboardEvent<HTMLTextAreaElement>) => {
    if (event.nativeEvent.isComposing) return
    if (event.key === "Enter" && !event.shiftKey) {
      event.preventDefault()
      event.currentTarget.form?.requestSubmit()
    }
    if (event.key === "Escape") {
      event.preventDefault()
      event.stopPropagation()
      setAsking(false)
    }
  }

  return (
    <div className="flex shrink-0 flex-col gap-2 border-t border-border px-3 py-1.5">
      {asking && (
        <form
          className="flex items-end gap-2 pt-1.5"
          onSubmit={(event) => {
            event.preventDefault()
            if (!sending) startSending(send)
          }}
        >
          <Textarea
            ref={focusOnMount}
            value={body}
            onChange={(event) => setBody(event.target.value)}
            onKeyDown={onKeyDown}
            readOnly={sending}
            aria-label={m.whiteboard_ask_label()}
            placeholder={m.whiteboard_ask_label()}
            className="max-h-32 min-h-9 flex-1 resize-none text-xs"
          />
          <Button type="submit" size="xs" disabled={text === "" || api === null || sending}>
            {m.whiteboard_ask_send()}
          </Button>
        </form>
      )}
      <div className="flex items-center gap-2">
        <p
          className={`min-w-0 flex-1 truncate text-xs ${status.type === "failed" ? "text-destructive" : "text-muted-foreground"}`}
        >
          {status.type === "failed" ? <span role="alert">{statusText(status)}</span> : statusText(status)}
        </p>
        {status.type === "failed" && (
          <Button
            variant="outline"
            size="xs"
            action={async () => {
              await sync.save()
            }}
          >
            {m.sidebar_retry()}
          </Button>
        )}
        {comments}
        <Button
          variant={asking ? "ghost" : "outline"}
          size="xs"
          disabled={api === null && !asking}
          action={() => setAsking((open) => !open)}
        >
          {asking ? m.common_cancel() : m.whiteboard_ask()}
        </Button>
      </div>
    </div>
  )
}
