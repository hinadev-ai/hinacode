import { useAtomValue } from "@effect/atom-react"
import { type IconComponent, FileMusicIcon, FileVideoIcon, ImageIcon } from "@hinacode/icons"
import type { UiElement } from "@hinacode/message-ui"
import { cn } from "cn"
import { AsyncResult } from "effect/reactivity"
import { use, useState } from "react"
import { MessageUiScope } from "../../lib/messageUi.ts"
import { captionsAtom } from "../../lib/rpc.ts"
import { inBrowser } from "../../lib/runtime.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { MediaPlayer } from "./MediaPlayer.tsx"
import { type Media, type MediaProblem, useMedia } from "./useMedia.ts"

type ElementOf<Type extends UiElement["type"]> = Extract<UiElement, { readonly type: Type }>

const RATIOS = {
  square: "aspect-square max-h-96",
  video: "aspect-video max-h-96",
  portrait: "aspect-3/4 max-h-96",
} as const

const ICONS: Record<"image" | "video" | "audio", IconComponent> = {
  image: ImageIcon,
  video: FileVideoIcon,
  audio: FileMusicIcon,
}

const PROBLEMS: Record<MediaProblem, () => string> = {
  missing: m.message_ui_media_missing,
  blocked: m.message_ui_media_blocked,
  unsupported: m.message_ui_media_unsupported,
  tooLarge: m.message_ui_media_too_large,
}

const fileName = (source: string | undefined) =>
  source
    ?.split(/[\\/]/)
    .at(-1)
    ?.replace(/[?#].*$/s, "") ?? ""

function MediaNotice({
  kind,
  label,
  media,
  frame,
  onRetry,
}: {
  kind: keyof typeof ICONS
  label: string
  media: Exclude<Media, { readonly status: "ready" }>
  frame: string
  onRetry: () => void
}) {
  const Icon = ICONS[kind]
  const action =
    media.status === "remote"
      ? media.load !== null && { text: m.message_ui_media_load(), run: media.load }
      : media.status !== "loading" && { text: m.common_retry(), run: onRetry }
  return (
    <fieldset
      aria-label={label}
      className="grid w-full min-w-0 grid-cols-1 rounded-md bg-muted text-xs text-muted-foreground *:col-start-1 *:row-start-1"
    >
      <div aria-hidden className={cn("w-full", kind === "audio" ? "min-h-15" : frame)} />
      <div
        className={cn(
          "flex min-w-0 items-center justify-center gap-2 p-3",
          kind === "audio" ? "flex-wrap" : "flex-col text-center",
        )}
      >
        <Icon aria-hidden className="size-5 shrink-0" />
        <div className={cn("min-w-0", kind === "audio" ? "grow basis-32" : "max-w-full")}>
          <p className="line-clamp-2 font-medium wrap-anywhere">{label}</p>
          <p className={cn("wrap-anywhere", media.status !== "remote" && "line-clamp-3")}>
            {media.status === "loading"
              ? m.message_ui_media_loading()
              : media.status === "remote"
                ? media.load === null
                  ? inBrowser()
                    ? m.message_ui_media_remote_blocked({ host: media.host })
                    : m.message_ui_media_remote_off({ host: media.host })
                  : m.message_ui_media_remote({ host: media.host })
                : PROBLEMS[media.status]()}
          </p>
        </div>
        {action !== false && (
          <Button variant="outline" size="sm" onClick={action.run}>
            {action.text}
          </Button>
        )}
      </div>
    </fieldset>
  )
}

const useFailure = (url: string | null) => {
  const [failed, setFailed] = useState<string | null>(null)
  return [url !== null && failed === url, () => setFailed(url), () => setFailed(null)] as const
}

export function ImageView({ element }: { element: ElementOf<"image"> }) {
  const { src, alt = "", ratio = "video" } = element.props
  const { media, attempt, retry } = useMedia(src, "image")
  const [failed, fail, reset] = useFailure(media.status === "ready" ? media.url : null)
  const frame = RATIOS[ratio]
  if (src === undefined)
    return (
      <div
        className={cn(
          "flex w-full min-w-0 flex-col items-center justify-center gap-1.5 overflow-hidden rounded-md bg-muted p-2 text-center text-xs text-muted-foreground",
          frame,
        )}
      >
        <ImageIcon aria-hidden className="size-5 shrink-0" />
        <span className="line-clamp-2 max-w-full wrap-anywhere">{alt}</span>
      </div>
    )
  if (media.status !== "ready" || failed)
    return (
      <MediaNotice
        kind="image"
        label={alt || fileName(src)}
        media={media.status === "ready" ? { status: "unsupported" } : media}
        frame={frame}
        onRetry={() => {
          reset()
          retry()
        }}
      />
    )
  return (
    <img
      key={attempt}
      src={media.url}
      alt={alt}
      onError={fail}
      className={cn("w-full min-w-0 rounded-md bg-muted object-contain", frame)}
    />
  )
}

function CaptionedVideo({ captions, ...player }: Parameters<typeof MediaPlayer>[0] & { captions: string }) {
  const threadId = use(MessageUiScope)?.threadId ?? ""
  const loaded = AsyncResult.getOrElse(useAtomValue(captionsAtom(threadId, captions)), () => null)
  return <MediaPlayer {...player} captions={loaded?.dataUrl} />
}

export function PlayerView({ element }: { element: ElementOf<"video"> | ElementOf<"audio"> }) {
  const kind = element.type
  const { src } = element.props
  const { ratio = "video", poster, captions } = element.type === "video" ? element.props : {}
  const { media, attempt, retry } = useMedia(src, kind)
  const { media: cover } = useMedia(poster, "image")
  const [failed, fail, reset] = useFailure(media.status === "ready" ? media.url : null)
  const label =
    element.props.label ?? (fileName(src) || (kind === "video" ? m.message_ui_video() : m.message_ui_audio()))
  const frame = kind === "video" ? RATIOS[ratio] : ""
  if (media.status !== "ready" || failed)
    return (
      <MediaNotice
        kind={kind}
        label={label}
        media={media.status === "ready" ? { status: "unsupported" } : media}
        frame={frame}
        onRetry={() => {
          reset()
          retry()
        }}
      />
    )
  const player = {
    kind,
    src: media.url,
    label,
    poster: cover.status === "ready" ? cover.url : undefined,
    frame,
    onUnplayable: fail,
  }
  return captions === undefined ? (
    <MediaPlayer key={attempt} {...player} />
  ) : (
    <CaptionedVideo key={attempt} {...player} captions={captions} />
  )
}
