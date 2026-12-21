import { CloseIcon, FileAddIcon, RefreshIcon, TrashIcon } from "@hinacode/icons"
import { cn } from "cn"
import { type FormEvent, startTransition, useState } from "react"
import { toast } from "sonner"
import type { DeviceId } from "../../../../shared/device.ts"
import { errorMessage } from "../../../lib/errorMessage.ts"
import { callPromise } from "../../../lib/rpc.ts"
import { m } from "../../../paraglide/messages.js"
import { useDrafts } from "../../../stores/drafts.ts"
import { useUi } from "../../../stores/ui.ts"
import { Input } from "../../ui/input.tsx"
import { IconAction } from "../TinyVmView.tsx"

const LOG_WINDOW_SECONDS = 300

type LogLevelFilter = "all" | "warn" | "error"
type LogSeverity = "info" | "warn" | "error"

const ERROR_PATTERN = /\b(error|err|exception|fatal|crash|fault|panic|unhandled|traceback|segfault)\b/i
const WARN_PATTERN = /\b(warn|warning|deprecated)\b/i
const LOGCAT_ERROR_PATTERN = /^\S+\s+\S+\s+\d+\s+\d+\s+[EF]\s|\b[EF]\//
const LOGCAT_WARN_PATTERN = /^\S+\s+\S+\s+\d+\s+\d+\s+W\s|\bW\//
const TIMESTAMP_PATTERN =
  /^((?:\d{4}-\d{2}-\d{2}[T\s]|\d{2}-\d{2}\s+)?\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:?\d{2})?)\s+(.*)$/

function classifySeverity(line: string): LogSeverity {
  if (ERROR_PATTERN.test(line) || LOGCAT_ERROR_PATTERN.test(line)) return "error"
  if (WARN_PATTERN.test(line) || LOGCAT_WARN_PATTERN.test(line)) return "warn"
  return "info"
}

function splitTimestamp(line: string): { readonly timestamp: string | null; readonly body: string } {
  const match = TIMESTAMP_PATTERN.exec(line)
  if (!match) return { timestamp: null, body: line }
  return { timestamp: match[1] ?? null, body: match[2] ?? "" }
}

const levelOptions: ReadonlyArray<{ readonly value: LogLevelFilter; readonly label: () => string }> = [
  { value: "all", label: m.devices_logs_level_all },
  { value: "warn", label: m.devices_logs_level_warn },
  { value: "error", label: m.devices_logs_level_error },
]

function encodeBase64(text: string) {
  const bytes = new TextEncoder().encode(text)
  let binary = ""
  for (const byte of bytes) binary += String.fromCharCode(byte)
  return btoa(binary)
}

export function useDeviceLogs(threadId: string, deviceId: DeviceId) {
  const [text, setText] = useState("")
  const [appFilter, setAppFilter] = useState("")
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState<string | null>(null)

  const refresh = (overrideApp?: string) => {
    const app = (overrideApp ?? appFilter).trim()
    setLoading(true)
    setError(null)
    startTransition(async () => {
      try {
        const result = await callPromise("device.logs", {
          threadId,
          device: deviceId,
          sinceSeconds: LOG_WINDOW_SECONDS,
          ...(app !== "" ? { app } : {}),
        })
        setText(result.text)
      } catch (cause) {
        setError(errorMessage(cause))
      } finally {
        setLoading(false)
      }
    })
  }

  const clear = () => {
    setText("")
    setError(null)
  }

  return { text, appFilter, setAppFilter, loading, error, refresh, clear }
}

export type DeviceLogsState = ReturnType<typeof useDeviceLogs>

interface DeviceLogsDrawerProps {
  readonly threadId: string
  readonly deviceName: string
  readonly logs: DeviceLogsState
  readonly onClose: () => void
}

export function DeviceLogsDrawer({ threadId, deviceName, logs, onClose }: DeviceLogsDrawerProps) {
  const [query, setQuery] = useState("")
  const [level, setLevel] = useState<LogLevelFilter>("all")
  const [attaching, setAttaching] = useState(false)

  const needle = query.trim().toLowerCase()
  const rawLines = logs.text === "" ? [] : logs.text.split("\n")
  const parsedLines = rawLines
    .filter((line) => line !== "")
    .map((line, index) => ({
      index,
      line,
      severity: classifySeverity(line),
      parts: splitTimestamp(line),
    }))

  const filteredLines = parsedLines.filter((entry) => {
    if (level === "warn" && entry.severity !== "warn") return false
    if (level === "error" && entry.severity !== "error") return false
    if (needle !== "" && !entry.line.toLowerCase().includes(needle)) return false
    return true
  })

  const filteredText = filteredLines
    .map((entry) => entry.line)
    .join("\n")
    .trim()

  const submitAppFilter = (event: FormEvent) => {
    event.preventDefault()
    logs.refresh()
  }

  const attachLogs = () => {
    if (filteredText === "") return
    startTransition(async () => {
      setAttaching(true)
      try {
        const staged = await callPromise("attachments.stage", {
          threadId,
          source: {
            dataUrl: `data:text/plain;base64,${encodeBase64(filteredText)}`,
            name: `${deviceName}-logs.log`,
          },
        })
        useDrafts.getState().addAttachments(threadId, [staged])
        useUi.getState().requestComposerFocus()
        toast.success(m.devices_logs_attached())
      } catch (cause) {
        toast.error(errorMessage(cause))
      } finally {
        setAttaching(false)
      }
    })
  }

  return (
    <section
      aria-label={m.devices_logs()}
      className="flex h-48 shrink-0 animate-fade-in flex-col border-t border-border bg-background"
    >
      <div className="flex shrink-0 items-center gap-1 border-b border-border px-2 py-1">
        <span className="truncate px-1 text-xs font-medium">{m.devices_logs()}</span>
        <div className="flex items-center rounded-md bg-muted/60 p-0.5">
          {levelOptions.map((option) => {
            const active = level === option.value
            return (
              <button
                key={option.value}
                type="button"
                aria-pressed={active}
                onClick={() => startTransition(() => setLevel(option.value))}
                className={cn(
                  "rounded px-1.5 py-0.5 text-2xs font-medium transition-colors outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  active
                    ? option.value === "error"
                      ? "bg-background text-destructive shadow-xs"
                      : option.value === "warn"
                        ? "bg-background text-attention shadow-xs"
                        : "bg-background text-foreground shadow-xs"
                    : "text-muted-foreground hover:text-foreground",
                )}
              >
                {option.label()}
              </button>
            )
          })}
        </div>
        <div className="flex-1" />
        <IconAction
          icon={RefreshIcon}
          label={m.devices_logs_refresh()}
          disabled={logs.loading}
          onClick={() => logs.refresh()}
          className={cn(logs.loading && "[&_svg]:animate-spin motion-reduce:[&_svg]:animate-none")}
        />
        <IconAction icon={TrashIcon} label={m.devices_logs_clear()} disabled={logs.text === ""} onClick={logs.clear} />
        <IconAction
          icon={FileAddIcon}
          label={m.devices_logs_send_to_agent()}
          disabled={filteredText === "" || attaching}
          onClick={attachLogs}
        />
        <IconAction icon={CloseIcon} label={m.devices_remove()} onClick={onClose} />
      </div>
      <div className="flex shrink-0 items-center gap-1.5 border-b border-border px-2 py-1.5">
        <form onSubmit={submitAppFilter} className="min-w-0 flex-1">
          <Input
            value={logs.appFilter}
            onChange={(event) => logs.setAppFilter(event.target.value)}
            aria-label={m.devices_logs_app_short()}
            placeholder={m.devices_logs_app_short()}
            spellCheck={false}
            autoCapitalize="off"
            autoCorrect="off"
            className="h-6 px-2 font-mono text-2xs"
          />
        </form>
        <Input
          value={query}
          onChange={(event) => setQuery(event.target.value)}
          aria-label={m.devices_logs_filter_placeholder()}
          placeholder={m.devices_logs_filter_placeholder()}
          spellCheck={false}
          autoCapitalize="off"
          autoCorrect="off"
          className="h-6 min-w-0 flex-1 px-2 font-mono text-2xs"
        />
      </div>
      {logs.error && (
        <p role="alert" className="shrink-0 border-b border-border px-2.5 py-1 text-xs text-destructive">
          {logs.error}
        </p>
      )}
      <div className="min-h-0 flex-1 scrollbar-gutter-stable overflow-auto bg-muted/20 p-2">
        {filteredLines.length === 0 ? (
          <p className="text-xs text-muted-foreground">{m.devices_logs_empty()}</p>
        ) : (
          <div role="log" className="flex flex-col gap-0.5 font-mono text-2xs leading-relaxed">
            {filteredLines.map((entry) => (
              <div
                key={entry.index}
                className={cn(
                  "wrap-anywhere whitespace-pre-wrap",
                  entry.severity === "error"
                    ? "text-destructive"
                    : entry.severity === "warn"
                      ? "text-attention"
                      : "text-foreground",
                )}
              >
                {entry.parts.timestamp !== null && (
                  <span className="text-muted-foreground tabular-nums">{`${entry.parts.timestamp} `}</span>
                )}
                <span>{entry.parts.body}</span>
              </div>
            ))}
          </div>
        )}
      </div>
    </section>
  )
}
