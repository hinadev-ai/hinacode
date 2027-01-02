import { FullscreenExitIcon, FullscreenIcon, PlayIcon, VolumeUpIcon } from "@hinacode/icons"
import { cn } from "cn"
import {
  createContext,
  type KeyboardEvent,
  type RefObject,
  type SyntheticEvent,
  use,
  useEffect,
  useEffectEvent,
  useId,
  useRef,
  useState,
} from "react"
import { RiClosedCaptioningLine, RiPauseLine, RiVolumeMuteLine } from "react-icons/ri"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { Slider } from "../ui/slider.tsx"

const SEEK_SECONDS = 5

export const SlideShown = createContext(true)

let nowPlaying: HTMLMediaElement | null = null

const claimPlayback = (element: HTMLMediaElement) => {
  if (nowPlaying !== element) nowPlaying?.pause()
  nowPlaying = element
}

const showCaptions = (element: HTMLMediaElement | null, visible: boolean) => {
  const track = element?.textTracks[0]
  if (track !== undefined) track.mode = visible ? "showing" : "hidden"
}

const setVolumeOf = (element: HTMLMediaElement | null, level: number) => {
  if (element === null) return
  element.volume = level
  element.muted = level === 0
}

const clock = (seconds: number) => {
  const whole = Math.floor(seconds)
  const hours = Math.floor(whole / 3600)
  const minutes = Math.floor(whole / 60) % 60
  const rest = String(whole % 60).padStart(2, "0")
  return hours > 0 ? `${hours}:${String(minutes).padStart(2, "0")}:${rest}` : `${minutes}:${rest}`
}

const useFullscreen = (target: RefObject<HTMLElement | null>) => {
  const [active, setActive] = useState(false)
  useEffect(() => {
    const update = () => setActive(document.fullscreenElement !== null && document.fullscreenElement === target.current)
    document.addEventListener("fullscreenchange", update)
    return () => document.removeEventListener("fullscreenchange", update)
  }, [target])
  const toggle = () => void (active ? document.exitFullscreen() : target.current?.requestFullscreen())
  return [active, toggle] as const
}

export function MediaPlayer({
  kind,
  src,
  label,
  poster,
  captions,
  frame = "",
  onUnplayable,
}: {
  kind: "video" | "audio"
  src: string
  label: string
  poster?: string
  captions?: string
  frame?: string
  onUnplayable: () => void
}) {
  const root = useRef<HTMLFieldSetElement>(null)
  const media = useRef<HTMLVideoElement & HTMLAudioElement>(null)
  const id = useId()
  const shown = use(SlideShown)
  const [playing, setPlaying] = useState(false)
  const [waiting, setWaiting] = useState(false)
  const [time, setTime] = useState(0)
  const [duration, setDuration] = useState<number | null>(null)
  const [volume, setVolume] = useState({ level: 1, muted: false })
  const [captionsOn, setCaptionsOn] = useState(false)
  const [fullscreen, toggleFullscreen] = useFullscreen(root)
  const length = duration !== null && Number.isFinite(duration) ? duration : null

  useEffect(() => {
    if (!shown) media.current?.pause()
  }, [shown])
  const adoptEarlyMetadata = useEffectEvent((element: HTMLVideoElement & HTMLAudioElement) => {
    if (element.error !== null) onUnplayable()
    else if (element.readyState >= HTMLMediaElement.HAVE_METADATA) {
      if (kind === "video" && element.videoWidth === 0) onUnplayable()
      setDuration(element.duration)
    }
  })
  useEffect(() => {
    const element = media.current
    if (element !== null) adoptEarlyMetadata(element)
    return () => {
      element?.pause()
      if (nowPlaying === element) nowPlaying = null
    }
  }, [])

  const toggle = () => {
    const element = media.current
    if (element === null) return
    if (!element.paused) return element.pause()
    element.play().catch(() => setPlaying(false))
  }
  const seek = (to: number) => {
    if (media.current === null || length === null) return
    const next = Math.min(length, Math.max(0, to))
    media.current.currentTime = next
    setTime(next)
  }
  const onKeyDownCapture = (event: KeyboardEvent) => {
    const step = { ArrowLeft: -1, ArrowRight: 1 }[event.key]
    const onVolume = event.target instanceof Element && event.target.closest("[data-volume]") !== null
    if (step === undefined || onVolume || length === null || event.altKey || event.ctrlKey || event.metaKey) return
    event.preventDefault()
    event.stopPropagation()
    seek((media.current?.currentTime ?? 0) + step * Math.min(SEEK_SECONDS, length / 10))
  }
  const toggleCaptions = () => {
    showCaptions(media.current, !captionsOn)
    setCaptionsOn(!captionsOn)
  }
  const setLevel = (level: number) => setVolumeOf(media.current, level)

  const shared = {
    ref: media,
    src,
    preload: "metadata",
    onPlay: ({ currentTarget }: SyntheticEvent<HTMLMediaElement>) => {
      claimPlayback(currentTarget)
      setPlaying(true)
    },
    onPause: () => setPlaying(false),
    onWaiting: () => setWaiting(true),
    onPlaying: () => setWaiting(false),
    onCanPlay: () => setWaiting(false),
    onTimeUpdate: ({ currentTarget }: SyntheticEvent<HTMLMediaElement>) => setTime(currentTarget.currentTime),
    onDurationChange: ({ currentTarget }: SyntheticEvent<HTMLMediaElement>) => setDuration(currentTarget.duration),
    onVolumeChange: ({ currentTarget }: SyntheticEvent<HTMLMediaElement>) =>
      setVolume({ level: currentTarget.volume, muted: currentTarget.muted }),
    onError: onUnplayable,
  } as const
  const silent = volume.muted || volume.level === 0
  const position = `${clock(time)} / ${length === null ? "–:––" : clock(length)}`

  return (
    <fieldset
      ref={root}
      aria-label={label}
      data-media={kind}
      onKeyDownCapture={onKeyDownCapture}
      className={cn("@container flex w-full min-w-0 flex-col gap-1", fullscreen && "bg-background p-4")}
    >
      {kind === "video" ? (
        <div className={cn("relative overflow-hidden rounded-md bg-muted", fullscreen ? "min-h-0 flex-1" : frame)}>
          {/* oxlint-disable-next-line jsx-a11y/media-has-caption, jsx-a11y/click-events-have-key-events, jsx-a11y/no-noninteractive-element-interactions -- the play button below does the same from the keyboard. */}
          <video
            {...shared}
            poster={poster}
            playsInline
            onClick={toggle}
            onLoadedMetadata={(event) => {
              if (event.currentTarget.videoWidth === 0) onUnplayable()
            }}
            className="absolute inset-0 size-full object-contain"
          >
            {captions !== undefined && <track kind="captions" src={captions} label={m.message_ui_captions()} />}
          </video>
          {(length === null || waiting) && duration !== Number.POSITIVE_INFINITY && (
            <p className="absolute start-2 bottom-2 rounded-sm bg-background/90 px-1.5 py-0.5 text-xs text-muted-foreground">
              {m.message_ui_media_loading()}
            </p>
          )}
        </div>
      ) : (
        <>
          <p className="text-sm font-medium wrap-anywhere">{label}</p>
          {/* oxlint-disable-next-line jsx-a11y/media-has-caption -- a voice sample carries no caption track. */}
          <audio {...shared} />
        </>
      )}
      <div className="flex min-w-0 flex-wrap items-center gap-x-1.5">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={playing ? m.message_ui_pause() : m.message_ui_play()}
          onClick={toggle}
        >
          {playing ? <RiPauseLine aria-hidden /> : <PlayIcon aria-hidden />}
        </Button>
        <span id={`${id}-seek`} className="sr-only">
          {m.message_ui_seek()}
        </span>
        <Slider
          aria-labelledby={`${id}-seek`}
          value={Math.min(time, length ?? 0)}
          min={0}
          max={length ?? 1}
          step={0.01}
          disabled={length === null}
          getAriaValueText={() => position}
          className="min-w-16 flex-1 py-1.5"
          onValueChange={seek}
        />
        <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{position}</span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={silent ? m.message_ui_unmute() : m.message_ui_mute()}
          onClick={() => {
            if (media.current === null) return
            if (silent && volume.level === 0) return setLevel(1)
            media.current.muted = !silent
          }}
        >
          {silent ? <RiVolumeMuteLine aria-hidden /> : <VolumeUpIcon aria-hidden />}
        </Button>
        <div data-volume className="relative hidden w-16 shrink-0 @md:block">
          <span id={`${id}-volume`} className="sr-only">
            {m.message_ui_volume()}
          </span>
          <Slider
            aria-labelledby={`${id}-volume`}
            value={silent ? 0 : Math.round(volume.level * 100)}
            getAriaValueText={(_, value) => `${value}%`}
            className="py-1.5"
            onValueChange={(next) => setLevel(next / 100)}
          />
        </div>
        {captions !== undefined && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={m.message_ui_captions()}
            aria-pressed={captionsOn}
            className="aria-pressed:bg-secondary"
            onClick={toggleCaptions}
          >
            <RiClosedCaptioningLine aria-hidden />
          </Button>
        )}
        {kind === "video" && (
          <Button
            variant="ghost"
            size="icon-sm"
            aria-label={fullscreen ? m.message_ui_exit_fullscreen() : m.message_ui_fullscreen()}
            onClick={toggleFullscreen}
          >
            {fullscreen ? <FullscreenExitIcon aria-hidden /> : <FullscreenIcon aria-hidden />}
          </Button>
        )}
      </div>
    </fieldset>
  )
}
