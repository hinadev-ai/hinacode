import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { router } from "expo-router"
import type { ReactNode } from "react"
import { StyleSheet, Text, View } from "react-native"
import { formatBytes } from "@/components/attachment-view"
import { Failure, Loading } from "@/components/files"
import { Button, EmptyState } from "@/components/ui"
import { radius } from "@/constants/theme"
import { serverName } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { useConnection } from "@/lib/connection"
import { copy } from "@/lib/copy"
import { entryIcon, previewMime } from "@/lib/file-kinds"
import type { LocalFile } from "@/lib/file-store"
import { appOpenings, fileLoads, type FileSource } from "@/lib/open-file"
import { asLoaded } from "@/lib/remote"

export function DownloadedFile({ source, children }: { source: FileSource; children: (file: LocalFile) => ReactNode }) {
  const atom = fileLoads(source)
  const load = useAtomValue(atom)
  const retry = useAtomRefresh(atom)
  const server = useConnection((state) => state.servers.find(({ id }) => id === source.server))
  const away = server === undefined || server.status === "offline" || server.status === "unauthorized"

  if (load.status === "failed") return <Failure message={load.message} onRetry={retry} />
  if (load.status === "offline" || (load.status === "loading" && away)) {
    const name = server === undefined ? "" : serverName(server)
    return <EmptyState icon="CloudOff" title={copy("mobile_files_offline", { name })} />
  }
  if (load.status === "loading") return <Progress received={load.received} size={load.size} />
  if (load.file.size === 0) return <EmptyState icon="File" title={copy("mobile_files_empty_file")} />
  return children(load.file)
}

function Progress({ received, size }: { received: number; size: number | null }) {
  const theme = useTheme()
  if (size === null) return <Loading label={copy("mobile_files_loading_file")} />
  const share = Math.round((received / size) * 100)
  return (
    <View style={styles.progress}>
      <View
        accessible
        accessibilityRole="progressbar"
        accessibilityLabel={copy("mobile_files_loading_file")}
        accessibilityValue={{ min: 0, max: 100, now: share }}
        style={[styles.track, { backgroundColor: theme.surfaceStrong }]}
      >
        <View style={[styles.bar, { width: `${share}%`, backgroundColor: theme.primary }]} />
      </View>
      <Text style={[styles.amount, { color: theme.textMuted }]}>
        {copy("mobile_files_progress", { received: formatBytes(received), size: formatBytes(size) })}
      </Text>
      <Button testID="file-cancel" label={copy("mobile_files_cancel")} onPress={() => router.back()} />
    </View>
  )
}

export function OtherAppFile({ file, name, mime }: { file: LocalFile; name: string; mime?: string }) {
  const atom = appOpenings(file, name, previewMime(name, mime) ?? null)
  const opened = asLoaded(useAtomValue(atom))
  const open = useAtomRefresh(atom)
  if (opened === null) return <Loading label={copy("mobile_files_opening")} />
  if ("error" in opened) return <Failure message={opened.error} onRetry={open} />
  return (
    <EmptyState
      icon={entryIcon(name, "file")}
      title={opened.value ? name : copy("mobile_files_no_app", { name })}
      hint={formatBytes(file.size)}
      action={
        opened.value ? (
          <Button testID="file-open" label={copy("mobile_files_open")} icon="External" onPress={open} />
        ) : (
          <Button label={copy("mobile_files_retry")} icon="Refresh" onPress={open} />
        )
      }
    />
  )
}

export const BlockedFile = () => (
  <EmptyState icon="Shield" title={copy("mobile_files_blocked")} hint={copy("mobile_files_blocked_hint")} />
)

const styles = StyleSheet.create({
  progress: { flex: 1, alignItems: "center", justifyContent: "center", gap: 12, padding: 24 },
  track: { width: "100%", maxWidth: 280, height: 4, borderRadius: radius.full, overflow: "hidden" },
  bar: { height: "100%" },
  amount: { fontSize: 14, fontVariant: ["tabular-nums"], textAlign: "center" },
})
