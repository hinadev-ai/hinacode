import { useAtomRefresh, useAtomValue } from "@effect/atom-react"
import { Stack, useLocalSearchParams } from "expo-router"
import { StyleSheet } from "react-native"
import { SafeAreaView } from "react-native-safe-area-context"
import { formatBytes } from "@/components/attachment-view"
import { BlockedFile, DownloadedFile, OtherAppFile } from "@/components/downloaded-file"
import { BinaryFile, FileTitle, ImageContent, MarkdownContent, TextContent } from "@/components/file-viewers"
import { Failure, Loading } from "@/components/files"
import { EmptyState } from "@/components/ui"
import { VideoPlayer } from "@/components/video-player"
import { useThreadServer } from "@/hooks/use-server"
import { useTheme } from "@/hooks/use-theme"
import { copy } from "@/lib/copy"
import { fileKind, isWebPage } from "@/lib/file-kinds"
import type { LocalFile } from "@/lib/file-store"
import { ATTACHMENT_LIMIT_BYTES, type FileSource, fileTexts } from "@/lib/open-file"
import { asLoaded } from "@/lib/remote"

type Params = { id: string; name: string; mime?: string; bytes: string } & (
  | { path: string; message?: undefined; call?: undefined }
  | { path?: undefined; message: string; call: string }
)

export default function AttachmentScreen() {
  const theme = useTheme()
  const { name } = useLocalSearchParams<Params>()
  return (
    <SafeAreaView edges={["bottom"]} style={[styles.screen, { backgroundColor: theme.background }]}>
      <Stack.Screen options={{ title: name, headerTitle: () => <FileTitle path={name} /> }} />
      <AttachmentBody />
    </SafeAreaView>
  )
}

function AttachmentBody() {
  const { id, path, message, call, name, mime = "", bytes: size } = useLocalSearchParams<Params>()
  const server = useThreadServer(id)
  const bytes = Number(size)
  if (fileKind(name, mime) === "blocked") return <BlockedFile />
  if (path !== undefined && bytes > ATTACHMENT_LIMIT_BYTES) {
    return (
      <EmptyState
        icon="File"
        title={copy("mobile_files_too_large", { name, limit: formatBytes(ATTACHMENT_LIMIT_BYTES) })}
        hint={copy("mobile_files_too_large_hint")}
      />
    )
  }
  if (server === undefined) return <Loading label={copy("mobile_files_loading_thread")} />
  const source: FileSource =
    path === undefined
      ? { type: "shared", server: server.id, threadId: id, messageId: message, callId: call, name, bytes }
      : { type: "attachment", server: server.id, path, name, bytes }
  return (
    <DownloadedFile source={source}>
      {(file) => <AttachmentContent key={file.uri} file={file} name={name} mime={mime} threadId={id} />}
    </DownloadedFile>
  )
}

type ContentProps = { file: LocalFile; name: string; mime: string; threadId: string }

function AttachmentContent(props: ContentProps) {
  const { file, name, mime } = props
  const other = <OtherAppFile file={file} name={name} mime={mime} />
  switch (fileKind(name, mime)) {
    case "image":
      return <ImageContent uri={file.uri} name={name} fallback={other} />
    case "video":
      return <VideoPlayer uri={file.uri} label={copy("mobile_files_video_label", { name })} />
    case "document":
      return other
    case "blocked":
      return <BlockedFile />
    case "svg":
    case "markdown":
    case "text":
      return <AttachmentText {...props} />
  }
}

function AttachmentText({ file, name, mime, threadId }: ContentProps) {
  const atom = fileTexts(file)
  const text = asLoaded(useAtomValue(atom))
  const retry = useAtomRefresh(atom)
  if (text === null) return <Loading label={copy("mobile_files_loading_file")} />
  if ("error" in text) return <Failure message={text.error} onRetry={retry} />
  if (fileKind(name, mime) === "markdown" && !text.value.binary)
    return <MarkdownContent file={text.value} root={null} path={name} threadId={threadId} />
  return (
    <TextContent
      file={text.value}
      path={name}
      binary={isWebPage(name, mime) ? <BinaryFile /> : <OtherAppFile file={file} name={name} mime={mime} />}
    />
  )
}

const styles = StyleSheet.create({ screen: { flex: 1 } })
