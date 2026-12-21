import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { FileCodeIcon, FileIcon, FileTextIcon, FileVideoIcon, ImageIcon } from "@hinacode/icons"
import { Effect } from "effect"
import { AsyncResult, Atom } from "effect/reactivity"
import { useState } from "react"
import { RiTextWrap } from "react-icons/ri"
import type { Artifact, ArtifactFile } from "../../../shared/artifact.ts"
import { useTheme } from "../../lib/appearance.ts"
import { codeRuns, highlighterFor, type Loaded } from "../../lib/codeTokens.ts"
import { errorMessage } from "../../lib/errorMessage.ts"
import { artifactFileAtom, familyOf } from "../../lib/rpc.ts"
import { useClientSettings } from "../../lib/settings.ts"
import { cn } from "../../lib/utils.ts"
import { m } from "../../paraglide/messages.js"
import { Button } from "../ui/button.tsx"
import { SkeletonList } from "../ui/skeleton.tsx"

const codeHighlighterAtom = familyOf((codeTheme: string | undefined, scheme: "dark" | "light", language: string) =>
  Atom.make(Effect.promise(() => highlighterFor(codeTheme, scheme, language))),
)

const LANGUAGES: Record<string, string> = {
  html: "html",
  htm: "html",
  css: "css",
  js: "javascript",
  mjs: "javascript",
  cjs: "javascript",
  ts: "typescript",
  tsx: "tsx",
  jsx: "jsx",
  json: "json",
  excalidraw: "json",
  svg: "xml",
  xml: "xml",
  md: "markdown",
  yaml: "yaml",
  yml: "yaml",
  toml: "toml",
  sh: "bash",
}

const extensionOf = (path: string) => {
  const dot = path.lastIndexOf(".")
  return dot === -1 ? "" : path.slice(dot + 1).toLowerCase()
}

const languageFor = (path: string) => LANGUAGES[extensionOf(path)] ?? "text"

const MAX_HIGHLIGHT_CHARS = 120_000
const MAX_DISPLAY_CHARS = 300_000
const SAFE_IMAGE_URL = /^data:image\/(?:png|jpeg|webp|gif|svg\+xml)(?:;charset=utf-8)?;base64,/i
const SAFE_VIDEO_URL = /^data:video\/(?:mp4|webm)(?:;charset=utf-8)?;base64,/i

export const isTextArtifactFile = (file: ArtifactFile) =>
  file.type.endsWith("; charset=utf-8") || file.type.startsWith("text/") || file.type === "application/json"

export const decodeDataUrlText = (dataUrl: string) => {
  const comma = dataUrl.indexOf(",")
  if (comma === -1) return ""
  const header = dataUrl.slice(0, comma)
  const body = dataUrl.slice(comma + 1)
  try {
    if (!header.includes(";base64")) return decodeURIComponent(body)
    const binary = atob(body)
    const bytes = Uint8Array.from(binary, (character) => character.charCodeAt(0))
    return new TextDecoder().decode(bytes)
  } catch {
    return ""
  }
}

const formatBytes = (size: number) => {
  if (size < 1024) return `${size} B`
  if (size < 1024 * 1024) return `${(size / 1024).toFixed(1)} KB`
  return `${(size / (1024 * 1024)).toFixed(1)} MB`
}

function FileTypeIcon({ file }: { file: ArtifactFile }) {
  if (file.type.startsWith("image/")) return <ImageIcon aria-hidden className="size-3.5 shrink-0" />
  if (file.type.startsWith("video/")) return <FileVideoIcon aria-hidden className="size-3.5 shrink-0" />
  if (file.type.startsWith("text/markdown") || file.type.startsWith("text/plain"))
    return <FileTextIcon aria-hidden className="size-3.5 shrink-0" />
  if (isTextArtifactFile(file)) return <FileCodeIcon aria-hidden className="size-3.5 shrink-0" />
  return <FileIcon aria-hidden className="size-3.5 shrink-0" />
}

const plainLines = (source: string) =>
  source.split("\n").map((line) => (line === "" ? [] : [{ text: line, color: undefined }]))

const splitLines = (loaded: Loaded | null, source: string, language: string) => {
  if (loaded === null || language === "text" || source.length > MAX_HIGHLIGHT_CHARS) {
    return plainLines(source)
  }
  try {
    const runs = codeRuns(loaded, source, language)
    const lines: Array<Array<{ readonly text: string; readonly color: string | undefined }>> = [[]]
    for (const run of runs) {
      if (run.text === "\n") {
        lines.push([])
      } else {
        lines.at(-1)?.push({ text: run.text, color: run.color })
      }
    }
    return lines
  } catch {
    return plainLines(source)
  }
}

function HighlightedSource({ source, language, wrap }: { source: string; language: string; wrap: boolean }) {
  const { codeTheme, scheme } = useTheme(useClientSettings().appearance.theme)
  const highlighterResult = useAtomValue(codeHighlighterAtom(codeTheme, scheme, language))
  const loaded = AsyncResult.getOrElse(highlighterResult, () => null)
  const displayed = source.length > MAX_DISPLAY_CHARS ? `${source.slice(0, MAX_DISPLAY_CHARS)}\n…` : source
  const lines = splitLines(loaded, displayed, language)

  return (
    <div className="min-h-0 flex-1 scrollbar-gutter-stable overflow-auto bg-background">
      <pre className="m-0 py-3 font-mono text-xs/5 text-foreground">
        <table className="w-full border-collapse">
          <tbody>
            {lines.map((tokens, index) => (
              <tr key={index} className="hover:bg-muted/40">
                <td
                  aria-hidden
                  className="w-10 shrink-0 px-3 text-right align-top text-muted-foreground/50 tabular-nums select-none"
                >
                  {index + 1}
                </td>
                <td className={cn("pe-4 align-top", wrap ? "wrap-anywhere whitespace-pre-wrap" : "whitespace-pre")}>
                  {tokens.length === 0
                    ? "\n"
                    : tokens.map((token, tokenIndex) => (
                        <span key={tokenIndex} style={token.color === undefined ? undefined : { color: token.color }}>
                          {token.text}
                        </span>
                      ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </pre>
    </div>
  )
}

function FileBody({ artifact, file, wrap }: { artifact: Artifact; file: ArtifactFile; wrap: boolean }) {
  const fileAtom = artifactFileAtom(artifact.environmentId ?? null, artifact.id, artifact.version, file.path)
  const loaded = useAtomValue(fileAtom)
  const refresh = useAtomRefresh(fileAtom)

  const failed = (message: string) => (
    <div role="alert" className="flex items-center gap-2 p-4">
      <p className="min-w-0 flex-1 text-xs wrap-anywhere text-destructive">
        {m.artifacts_code_failed({ path: file.path, message })}
      </p>
      <Button variant="outline" size="xs" onClick={refresh}>
        {m.sidebar_retry()}
      </Button>
    </div>
  )

  return AsyncResult.builder(loaded)
    .onInitial(() => (
      <div className="p-4">
        <SkeletonList label={m.artifacts_code_loading()} rows={5} rowClassName="h-4" />
      </div>
    ))
    .onSuccess(({ dataUrl }) => {
      if (isTextArtifactFile(file)) {
        const source = decodeDataUrlText(dataUrl)
        return <HighlightedSource source={source} language={languageFor(file.path)} wrap={wrap} />
      }
      if (file.type.startsWith("image/") && SAFE_IMAGE_URL.test(dataUrl)) {
        return (
          <div className="flex min-h-0 flex-1 scrollbar-gutter-both items-center justify-center overflow-auto bg-muted/30 p-6">
            <img
              src={dataUrl}
              alt={file.path}
              className="max-h-full max-w-full rounded-md object-contain shadow-sm ring-1 ring-foreground/10"
            />
          </div>
        )
      }
      if (file.type.startsWith("video/") && SAFE_VIDEO_URL.test(dataUrl)) {
        return (
          <div className="flex min-h-0 flex-1 scrollbar-gutter-both items-center justify-center overflow-auto bg-muted/30 p-6">
            <video
              src={dataUrl}
              controls
              className="max-h-full max-w-full rounded-md shadow-sm ring-1 ring-foreground/10"
            >
              <track kind="captions" />
            </video>
          </div>
        )
      }
      return (
        <div className="flex min-h-0 flex-1 items-center justify-center p-6 text-xs text-muted-foreground">
          {m.artifacts_code_binary({ type: file.type, size: formatBytes(file.size) })}
        </div>
      )
    })
    .onError((error) => failed(errorMessage(error)))
    .orElse(() => failed(""))
}

export function ArtifactCodeView({
  artifact,
  activeFile,
  onSelectFile,
}: {
  artifact: Artifact
  activeFile: string
  onSelectFile: (path: string) => void
}) {
  const [wrap, setWrap] = useState(false)
  const file = artifact.files.find((candidate) => candidate.path === activeFile) ?? artifact.files[0]
  if (file === undefined) return null

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col">
      {artifact.files.length > 1 && (
        <fieldset
          aria-label={m.artifacts_files_label()}
          className="flex min-w-0 shrink-0 scrollbar-none items-center gap-1 overflow-x-auto border-b border-border bg-muted/30 px-2 py-1.5"
        >
          {artifact.files.map((candidate) => {
            const active = candidate.path === file.path
            return (
              <button
                key={candidate.path}
                type="button"
                aria-pressed={active}
                onClick={() => onSelectFile(candidate.path)}
                className={cn(
                  "flex shrink-0 items-center gap-1.5 rounded-md px-2 py-1 text-xs transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? "bg-background font-medium text-foreground shadow-xs ring-1 ring-foreground/10"
                    : "text-muted-foreground hover:bg-muted hover:text-foreground",
                )}
              >
                <FileTypeIcon file={candidate} />
                <span className="max-w-44 truncate font-mono">{candidate.path}</span>
              </button>
            )
          })}
        </fieldset>
      )}
      <div className="flex shrink-0 items-center justify-between gap-2 border-b border-border bg-muted/20 px-3 py-1">
        <span className="min-w-0 truncate font-mono text-2xs text-muted-foreground" title={file.path}>
          {file.path} · {formatBytes(file.size)}
        </span>
        {isTextArtifactFile(file) && (
          <Button
            variant="ghost"
            size="icon-xs"
            aria-label={m.artifacts_code_wrap()}
            title={m.artifacts_code_wrap()}
            aria-pressed={wrap}
            className="aria-pressed:bg-muted aria-pressed:text-foreground"
            action={() => setWrap((current) => !current)}
          >
            <RiTextWrap aria-hidden />
          </Button>
        )}
      </div>
      <FileBody artifact={artifact} file={file} wrap={wrap} />
    </div>
  )
}
